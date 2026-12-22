# 資料庫規則測試與發布

都在 `bookshelf` 資料夾底下跑。需要 Java 21(2026-12-22 已用 winget 裝 Microsoft OpenJDK 21)與 `tests/rules/node_modules`(`cd tests/rules && npm install`)。

Bash 先設好 Java:

```bash
export JAVA_HOME="/c/Program Files/Microsoft/jdk-21.0.13.103-hotspot"; export PATH="$JAVA_HOME/bin:$PATH"
```

## 1. 規則自動測試(不碰正式資料庫)

```bash
firebase emulators:exec --only firestore --project demo-concento "node tests/rules/rules.test.mjs"
```

最後一行 `rules: N passed, 0 failed` 才算過。改 `firestore.rules` 就要補測試、重跑。

## 2. 用真的頁面在本機走一遍(不碰正式資料庫)

```bash
firebase emulators:start --only firestore,auth --project my-bookshelf-5bfa2
```

另外起本機網頁(`.claude/launch.json` 的 `concento`,埠 8124),開 `http://localhost:8124/?emu=1`。
`?emu=1` 只在 localhost 有效,會讓頁面改連本機模擬器。帳號用模擬器的 REST 建(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`),資料用 `Authorization: Bearer owner` 直接種。

第一次跑 Java 時 Windows 防火牆會問要不要允許公用網路,按取消即可(只用 127.0.0.1)。

## 3. 發布到正式環境

firebase CLI 在這台沒有登入,規則走 Firebase 後台(專案 Edge `hs-site` 已登入):

```bash
python -I -X utf8 E:/SHITTTT/tools/edge_project/edge_project.py launch hs-site
python -I -X utf8 tests/rules/publish_rules.py diff      # 先看線上跟本機差在哪
python -I -X utf8 tests/rules/publish_rules.py publish   # 貼上、按發布、讀回來比對
python -I -X utf8 E:/SHITTTT/tools/edge_project/edge_project.py close hs-site
```

發布後約一分鐘生效,從外面用 curl 再驗一次(沒登入讀 `users/<uid>/hiddenBooks` 應回 403)。

## 順序

規則是「只增不減」時:先發布規則,再部署程式。程式在規則還沒上線時會自動退回舊做法,不會壞。
