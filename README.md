# 香港升中備戰 · 每日 20 分鐘小基地（全聯網進階版）

專為香港小六學生同家長設計嘅升中備戰 Web App，支援手機、iPad、電腦即時線上開啟（亦可加入主畫面當 App 用）。

- **線上網址**：`https://ze16888-bit.github.io/hk-s1-prep/`
- **預設家長 PIN 碼**：`8888`（解鎖後請立即喺「🔒 家長專區」更改）

---

## 核心功能
- **每日 20 分鐘任務 ＋ 作文 30 分鐘專用計時器**（每週自動保證 **中文隨機出現 3–4 次**）
- **34 題各科筆試**：中文 12・英文 8・數學 8・常識／人文與科學 6
- **雙向 AI 面試模擬（12 題）**：支援粵語／英語 TTS 朗讀、語音輸入，接駁後端可啟用 **真 LLM 考官無限貼題對答**
- **中英文作文（6 題）**：即時字數／詞數進度、大綱、好詞好句、範文參考，接駁後端可啟用 **AI 即時批改並評分（0–100）**
- **雙軌獎勵系統（首頁看板常駐）**：
  - 打機時間：`<80` 扣 10 分鐘｜`80–95` +10 分鐘｜`96–99` +10（或 +15）分鐘｜`100` 滿分雙倍（+20 / +30 分鐘）
  - 現金獎勵：**120 積分 ＝ HK$50 現金**（打卡 +5、筆試答啱 +2、綜合評分 +10/+15/+25）
- **家長 PIN 碼鎖**：結算評分、改規則、兌換打機時間／HK$50 現金、雲端設定、匯入備份、重置進度全部上鎖保護
- **雲端資料庫自動同步**：接駁 Cloudflare Workers + KV 後，屋企 iPad／手機／電腦自動即時同步餘額與進度

---

## 啟用「真 AI API ＋ 雲端同步後端」（Cloudflare Workers 免費版，約 3 分鐘）

> **安全提醒**：`GEMINI_API_KEY`（或 `OPENAI_API_KEY`）同 `FAMILY_SYNC_TOKEN` **只會存放於 Cloudflare Worker Secrets**，絕對唔會暴露喺公開網頁入面！

```bash
cd worker
npm install
npx wrangler login

# 1. 建立免費雲端資料庫 KV，記下輸出的 id 並貼入 worker/wrangler.toml
npx wrangler kv namespace create PREP_KV

# 2. 設定安全金鑰（二選一：Gemini 推薦，有免費額度；或 OpenAI 相容 API）
npx wrangler secret put GEMINI_API_KEY
# （如用 OpenAI 相容 API，可改用：npx wrangler secret put OPENAI_API_KEY）

# 設定你自訂嘅家庭雲端同步密碼（例如一組 8–16 位英數字）
npx wrangler secret put FAMILY_SYNC_TOKEN

# 3. 部署上雲端
npx wrangler deploy
```

部署成功後會得到一條後端網址（例如 `https://hk-s1-prep-api.你的帳號.workers.dev`）：
1. 打開網站 `https://ze16888-bit.github.io/hk-s1-prep/`
2. 撳 **「🔒 家長專區」** → 輸入 PIN 解鎖
3. 喺 **「☁️ 聯網後端設定（AI ＋ 雲端同步）」** 填入：
   - **後端 API 網址**：`https://hk-s1-prep-api.你的帳號.workers.dev`
   - **家庭同步代碼**：例如 `myhome-s1`
   - **同步密碼（Sync Token）**：同上面設定嘅一樣
4. 撳 **「測試連線並同步」**，見到綠燈 `🟢 已連網雲端 AI` 就大功告成！另一部手機／iPad 填返同樣三項就自動即時同步進度同餘額。
