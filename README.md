# CharFlow

本地端工具：綁定 ComfyUI workflow + 角色 LoRA，用本地 LLM（Ollama / Qwen3）依故事訴求產生一系列場景 prompt，再批次呼叫 ComfyUI 生成圖片。

## 啟動

```
cd D:\CharFlow
npm install      # 第一次
npm start
```

## 使用流程

1. **設定**：填 ComfyUI 路徑、ComfyUI 網址（預設 `http://127.0.0.1:8188`）、Ollama 網址與模型（例如 `qwen3:30b-a3b`）、輸出資料夾。按「測試連線 / 列出模型」確認。
2. **角色庫**：新增角色 = 選一個 LoRA + 觸發詞 + 固定外觀 prompt（可設專屬負向）。存一次，下次直接選。
3. **Workflow**：
   - 在 ComfyUI 開 **Dev mode**（設定 → Enable Dev mode Options）→ 選單 **Save (API Format)** 匯出 JSON。
   - 回到本工具按「匯入 workflow」。工具會自動偵測「主正向 prompt 節點 / 負向 / seed / LoRA」對應；可手動覆寫後儲存。
   - 若 workflow 主鏈沒有 LoRA 節點，生成時會自動插入一個 LoraLoader 套用角色 LoRA。
4. **故事 / 生成**：
   - 選角色 + workflow，輸入故事訴求，設定「場景數 / 每場景張數」。
   - 按「① 產生場景 prompt」→ LLM 產出有前後邏輯的場景序列（可逐場編輯）。
   - 按「② 開始生成圖片」→ 每個場景排隊指定張數（變動 seed 做差分），圖片依「專案 / 場景」存到輸出資料夾並顯示在 gallery。

## 重點設計

- 只吃 ComfyUI **API 格式** workflow（`/prompt` 端點要求）。匯入 UI 格式會被擋下並提示。
- 最終正向 prompt = `角色觸發詞 + 角色固定 prompt + 場景 prompt`；負向固定。
- 每場景張數用「同場景多次排隊 + 隨機 seed」實作（比 batch_size 省 VRAM 又有差分）。
- 資料存在 `data/`（settings / characters / workflows / projects）；匯入的 API JSON 存在 `data/workflows/`。

## 開發測試

```
node test_graph.js   # 驗證節點拓樸偵測 + LoRA 注入邏輯
```
