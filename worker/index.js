/**
 * 香港升中備戰小基地 · 聯網後端 API（Cloudflare Workers + KV）
 * 功能：
 *   1. GET  /api/health      -> 檢查後端與 AI / 雲端 KV 狀態
 *   2. GET  /api/state       -> 讀取家庭雲端進度（需 x-sync-token 與 familyId）
 *   3. PUT  /api/state       -> 儲存家庭雲端進度（需 x-sync-token 與 familyId）
 *   4. POST /api/interview   -> 真 AI 雙向升中面試考官（支援粵語 / 英語）
 *   5. POST /api/grade       -> 真 AI 作文批改評分（回傳 0–100 JSON 分數與建議）
 *
 * 金鑰安全：GEMINI_API_KEY（或 OPENAI_API_KEY）及 FAMILY_SYNC_TOKEN 只存放於 Worker Secrets。
 */

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const allowOrigin = allowed.includes(origin) ? origin : (allowed[0] || '*');
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-sync-token',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function jsonRes(request, env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request, env)
    }
  });
}

function constantTimeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let out = 0;
  for (let i = 0; i < sa.length; i++) out |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return out === 0;
}

function requireAuth(request, env) {
  const expected = env.FAMILY_SYNC_TOKEN || '';
  if (!expected) return { ok: false, status: 500, error: '後端未設定 FAMILY_SYNC_TOKEN secret' };
  const provided = request.headers.get('x-sync-token') || '';
  if (!constantTimeEqual(provided, expected)) {
    return { ok: false, status: 401, error: '同步密碼（Sync Token）唔啱或未填寫' };
  }
  return { ok: true };
}

function sanitizeFamilyId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  return cleaned.slice(0, 48) || 'default-family';
}

async function callLLM(env, systemPrompt, messages, expectJson = false) {
  // Priority 1: Gemini API
  if (env.GEMINI_API_KEY) {
    const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    const contents = messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.text || '') }]
    }));
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: expectJson ? 0.25 : 0.65,
        maxOutputTokens: expectJson ? 4096 : 450,
        ...(expectJson ? { responseMimeType: 'application/json' } : {})
      }
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errTxt = await res.text();
      throw new Error(`Gemini API HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) throw new Error('Gemini 回傳空內容');
    return text;
  }

  // Priority 2: OpenAI-compatible API
  if (env.OPENAI_API_KEY) {
    const base = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = env.OPENAI_MODEL || 'gpt-4o-mini';
    const body = {
      model,
      temperature: expectJson ? 0.25 : 0.65,
      max_tokens: expectJson ? 1024 : 450,
      ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map(m => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.text || '')
        }))
      ]
    };
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.OPENAI_API_KEY}`
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errTxt = await res.text();
      throw new Error(`OpenAI API HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content || '';
    if (!text) throw new Error('OpenAI API 回傳空內容');
    return text;
  }

  throw new Error('後端未設定 GEMINI_API_KEY 或 OPENAI_API_KEY');
}


async function generateWeeklyQuestions(env) {
  if (!env.PREP_KV) throw new Error('未綁定 PREP_KV');
  const existingRaw = await env.PREP_KV.get('weekly_questions');
  const existing = existingRaw ? JSON.parse(existingRaw) : { quiz: [], interview: [], writing: [], updatedAt: 0 };
  const stamp = Date.now().toString(36).slice(-4);
  const sys = `你係香港資深小學六年級升中呈分試及 Band 1 中學面試命題專家。請生成每週最新練習題庫，貼近香港本地生活及升中程度（繁體中文，英文題除外）。
請嚴格只回傳以下 JSON 格式：
{
  "quiz": [{"id":"ai_q1_${stamp}","subject":"chi 或 eng 或 math 或 gs（中英數常各2題共8題）","type":"題型","question":"題目","options":["A. 選項1","B. 選項2","C. 選項3","D. 選項4"],"answer":0,"explanation":"解說"}],
  "interview": [{"id":"ai_i1_${stamp}","category":"personal 或 situation 或 english 或 group（1粵語1英文共2題）","lang":"粵語 或 English","title":"標題","prompt":"問題","framework":["步驟1","步驟2"],"modelAnswer":"示範回答","followUps":["追問1"],"rubric":["重點1","重點2"]}],
  "writing": [{"id":"ai_w1_${stamp}","lang":"chi 或 eng","genre":"文體","title":"作文題目","prompt":"要求","targetMin":250,"targetMax":400}]
}`;
  const raw = await callLLM(env, sys, [{ role: 'user', text: '請生成本週最新香港升中模擬題庫，批次代號：' + stamp }], true);
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)[0]); }
  const merged = {
    updatedAt: Date.now(),
    quiz: [...(parsed.quiz || []), ...(existing.quiz || [])].slice(0, 48),
    interview: [...(parsed.interview || []), ...(existing.interview || [])].slice(0, 12),
    writing: [...(parsed.writing || []), ...(existing.writing || [])].slice(0, 6)
  };
  await env.PREP_KV.put('weekly_questions', JSON.stringify(merged));
  return { addedQuiz: (parsed.quiz || []).length, addedInterview: (parsed.interview || []).length, addedWriting: (parsed.writing || []).length };
}

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(generateWeeklyQuestions(env)); },

  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // 1. Health check (no secret leak)
      if (path === '/api/health' && request.method === 'GET') {
        return jsonRes(request, env, {
          ok: true,
          service: 'hk-s1-prep-api',
          hasAI: !!(env.GEMINI_API_KEY || env.OPENAI_API_KEY),
          aiProvider: env.GEMINI_API_KEY ? 'gemini' : (env.OPENAI_API_KEY ? 'openai' : 'none'),
          hasKV: !!env.PREP_KV,
          hasToken: !!env.FAMILY_SYNC_TOKEN
        });
      }

      // All data & AI endpoints require family sync token
      if (path === '/api/questions' && request.method === 'GET') {
        const raw = await env.PREP_KV.get('weekly_questions');
        return jsonRes(request, env, { ok: true, ...(raw ? JSON.parse(raw) : { updatedAt: 0, quiz: [], interview: [], writing: [] }) });
      }
      const auth = requireAuth(request, env);
      if (!auth.ok) return jsonRes(request, env, { ok: false, error: auth.error }, auth.status);

      // 2. Cloud Sync: GET state
      if (path === '/api/questions/refresh' && request.method === 'POST') {
        return jsonRes(request, env, { ok: true, ...(await generateWeeklyQuestions(env)) });
      }
      if (path === '/api/state' && request.method === 'GET') {
        if (!env.PREP_KV) return jsonRes(request, env, { ok: false, error: '未綁定 PREP_KV 資料庫' }, 500);
        const familyId = sanitizeFamilyId(url.searchParams.get('familyId'));
        const raw = await env.PREP_KV.get(`state:${familyId}`);
        if (!raw) return jsonRes(request, env, { ok: true, familyId, exists: false, data: null });
        const parsed = JSON.parse(raw);
        return jsonRes(request, env, { ok: true, familyId, exists: true, updatedAt: parsed.updatedAt || 0, data: parsed.state || null });
      }

      // 3. Cloud Sync: PUT state
      if (path === '/api/state' && request.method === 'PUT') {
        if (!env.PREP_KV) return jsonRes(request, env, { ok: false, error: '未綁定 PREP_KV 資料庫' }, 500);
        const body = await request.json();
        const familyId = sanitizeFamilyId(body.familyId);
        if (!body.state || typeof body.state !== 'object') {
          return jsonRes(request, env, { ok: false, error: '缺少 state 物件' }, 400);
        }
        const payload = {
          updatedAt: Date.now(),
          state: body.state
        };
        await env.PREP_KV.put(`state:${familyId}`, JSON.stringify(payload));
        return jsonRes(request, env, { ok: true, familyId, updatedAt: payload.updatedAt });
      }

      // 4. Real AI Two-Way Interview Examiner
      if (path === '/api/interview' && request.method === 'POST') {
        const body = await request.json();
        const { topicTitle, prompt, lang, history } = body || {};
        if (!Array.isArray(history) || history.length === 0) {
          return jsonRes(request, env, { ok: false, error: '缺少對話歷史 history' }, 400);
        }
        const isEng = lang === 'English';
        const sys = isEng
          ? `You are a warm, encouraging Hong Kong Secondary 1 (Band 1 EMI) admission interview examiner speaking with a Primary 6 student.
Current topic: "${topicTitle}". Main question: "${prompt}".
Rules:
- ALWAYS respond directly to the exact content the student just said. Never give generic off-topic replies.
- Use natural, friendly English suitable for an 11-12 year old HK student.
- Keep each turn concise (2-4 sentences): 1 brief specific praise or gentle tip, then 1 natural follow-up question.
- If the student asks you to repeat or says they don't understand, kindly rephrase the question more simply.
- If the student has answered 3 or more turns, end with a short warm wrap-up and an estimated practice impression (e.g., confidence, structure, one quick improvement).`
          : `你係一位親切、專業、善於引導嘅香港中學升中面試考官（Band 1 學校風格），正在同小六學生進行一對一粵語面試對話。
目前題目：「${topicTitle}」。主問題：「${prompt}」。
嚴格規則：
- 必須用自然嘅香港廣東話（繁體中文）回覆，切勿答非所問，必須緊扣學生啱啱講嘅具體內容（例如佢提過嘅活動、原因、立場或人物）。
- 語氣友善鼓勵、符合 11–12 歲學生程度，唔好長篇大論。
- 每次回覆控制在 2–4 句：先俾 1 句具體讚賞或溫柔改善提示，再接住學生內容問 1 條自然追問。
- 如果學生話唔明或者請你重複，用更淺白嘅方式重新問一次，並讚佢主動有禮貌。
- 如果學生已經作答滿 3 輪，喺結尾加上一句總結評語（讚點＋1 個具體改善建議）。`;

        const llmMsgs = history.slice(-10).map(h => ({
          role: h.role === 'ai' ? 'assistant' : 'user',
          text: String(h.text || '')
        }));

        const reply = await callLLM(env, sys, llmMsgs, false);
        return jsonRes(request, env, { ok: true, reply });
      }

      // 5. Real AI Essay Grading (0-100 JSON)
      if (path === '/api/grade' && request.method === 'POST') {
        const body = await request.json();
        const { title, genre, prompt, lang, targetMin, targetMax, essay } = body || {};
        if (!essay || String(essay).trim().length < 10) {
          return jsonRes(request, env, { ok: false, error: '作文內容太短，請寫多啲再批改' }, 400);
        }
        const isEng = lang === 'eng';
        const sys = `你係資深香港小學六年級升中${isEng ? '英文' : '中文'}作文評卷老師。請按香港小六升中標準，公平且有建設性地批改學生作文（滿分 100 分）。
題目：${title}（文體：${genre}）
要求：${prompt}
建議長度：${targetMin}–${targetMax} ${isEng ? 'words' : '字'}

請嚴格只回傳以下 JSON 物件，所有評語使用香港繁體中文（英文例子維持英文）：
{
  "totalScore": 0至100整數,
  "breakdown": {
    "content": 0至35整數,
    "language": 0至30整數,
    "structure": 0至20整數,
    "mechanics": 0至15整數
  },
  "strengths": ["優點1", "優點2"],
  "improvements": ["具體改善建議1（指出邊句可以點改）", "具體改善建議2"],
  "sampleRewrite": "揀學生寫得較弱嘅 1 句，示範點樣改寫得更靚",
  "overallComment": "2 句溫暖鼓勵兼具體嘅總評"
}
評分提醒：高分 (>95) 只俾內容真摯豐富、結構完整、幾乎零錯字文法嘅佳作；一般流暢作品通常在 80–93 分；離題或嚴重不足低過 80 分。`;

        const raw = await callLLM(env, sys, [{ role: 'user', text: String(essay) }], true);
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (e) {
          const match = raw.match(/\{[\s\S]*\}/);
          if (!match) throw new Error('AI 批改格式解析失敗');
          parsed = JSON.parse(match[0]);
        }
        const total = Math.max(0, Math.min(100, Math.round(Number(parsed.totalScore) || 0)));
        return jsonRes(request, env, {
          ok: true,
          result: {
            totalScore: total,
            breakdown: parsed.breakdown || {},
            strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
            improvements: Array.isArray(parsed.improvements) ? parsed.improvements : [],
            sampleRewrite: String(parsed.sampleRewrite || ''),
            overallComment: String(parsed.overallComment || '')
          }
        });
      }

      return jsonRes(request, env, { ok: false, error: '找不到此 API 路徑' }, 404);
    } catch (err) {
      return jsonRes(request, env, { ok: false, error: String(err.message || err) }, 500);
    }
  }
};
