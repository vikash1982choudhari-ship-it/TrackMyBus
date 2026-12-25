# TrackMyBus — Automatic Live Deployment & Android Update Guide

यह गाइड आपकी मुख्य **GitHub Repository** से **Cloudflare Pages (Live Website)**, **Render Free Web Service (Express + WebSocket + SSE Backend)**, **GitHub Actions Android APK (`com.trackmybus.app`)**, और **Self-Hosted GitHub Releases OTA Update System** को जोड़ने के सभी वास्तविक कदम बताती है।

> **महत्वपूर्ण:** इस पब्लिक या प्राइवेट रिपॉजिटरी में कभी भी API Key, Password, या `.jks` Keystore फ़ाइल **Commit न करें**। सभी Secrets नीचे बताए गए **GitHub Secrets** और **Render Environment Variables** में ही रखें।

---

## 1. Express + WebSocket Backend (Render Free Web Service)

1. [Render Dashboard](https://dashboard.render.com) खोलें → **New** → **Blueprint** चुनें।
2. अपनी **TrackMyBus GitHub Repository** सेलेक्ट करें। Render अपने आप `render.yaml` पढ़ लेगा।
3. **Environment Variables** सेट करें:
   - `CORS_ALLOWED_ORIGINS` = `https://<your-project>.pages.dev,https://localhost,capacitor://localhost`
   - `CORS_ALLOWED_PAGES_HOST` = `<your-project>.pages.dev`
   - (वैकल्पिक) `GOOGLE_MAPS_API_KEY`, `GEMINI_API_KEY`, `ADMIN_BOOTSTRAP_PASSCODE`, `SUPER_ADMIN_PASSCODE`
4. Deploy पूरा होने पर अपना वास्तविक Backend URL कॉपी करें (जैसे: `https://trackmybus-backend.onrender.com`)।
5. Verify करें:
   - `https://<your-backend>.onrender.com/api/health` → `{ "status": "ok" }`
   - `https://<your-backend>.onrender.com/api/demo-gps/health` → `{ "ok": true }`

> **Render Free Tier Note:** 15 मिनट निष्क्रिय रहने पर सर्वर spin-down होता है और जागने में ~30–60 सेकंड लगते हैं। इनबाउंड WebSocket मैसेज से टाइमर रीसेट होता रहता है। चूँकि Free डिस्क अस्थायी (ephemeral) होती है, प्रोडक्शन लॉगिन डेटा के लिए स्थायी Firebase Firestore या Persistent Disk की सिफारिश की जाती है।

---

## 2. Live Website Hosting (Cloudflare Pages Free Tier)

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → अपना प्रोजेक्ट बनाएँ (उदाहरण नाम: `trackmybus`)।
2. Cloudflare में **API Token** बनाएँ (`Account > Cloudflare Pages > Edit`) और अपना **Account ID** कॉपी करें।
3. अपनी GitHub Repository → **Settings → Secrets and variables → Actions** में ये **Secrets** जोड़ें:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `VITE_API_BASE_URL` = `https://<your-backend>.onrender.com`
   - `VITE_WS_BASE_URL` = `wss://<your-backend>.onrender.com`
   - `VITE_OTA_MANIFEST_URL` = `https://<your-project>.pages.dev/ota/manifest.json`
   - (वैकल्पिक) `RENDER_DEPLOY_HOOK_URL`
4. (वैकल्पिक) **Variables** टैब में:
   - `CLOUDFLARE_PAGES_PROJECT` = `trackmybus` (यदि नाम अलग हो)
   - `VITE_DEMO_MODE` = `true` (या प्रोडक्शन लॉगिन चालू करने के लिए `false`)

हर `main` push पर GitHub Actions अपने आप TypeScript check, Vite build, OTA bundle publish और Cloudflare Pages live deploy करेगा।

---

## 3. Permanent Android Signing Keystore (एक बार अपने कंप्यूटर पर)

```bash
keytool -genkeypair -v \
  -keystore trackmybus-release.jks \
  -alias trackmybus \
  -keyalg RSA -keysize 2048 -validity 10000
```

> इस `.jks` फ़ाइल और पासवर्ड का सुरक्षित ऑफलाइन बैकअप रखें। `com.trackmybus.app` के भविष्य के सभी APK अपडेट इसी Key से साइन होने चाहिए।

Base64 में बदलें (Linux/macOS):
```bash
base64 -w 0 trackmybus-release.jks
```
Windows PowerShell:
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("trackmybus-release.jks"))
```

अब **GitHub Repository → Settings → Secrets and variables → Actions** में ये **4 Secrets** जोड़ें:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS` (`trackmybus`)
- `ANDROID_KEY_PASSWORD`

---

## 4. APK Download और Automatic Update प्रक्रिया

- **Web UI बदलाव (src/, public/, styles):**
  - GitHub `main` पर Push → Cloudflare Pages तुरंत Live Update → `/ota/manifest.json` अपडेट + GitHub Releases में नया SHA-256 verified OTA ZIP अपलोड।
  - Android App अगली बार खुलते ही compatible बंडल को बैकग्राउंड में डाउनलोड करता है, SHA-256 जाँचता है, और बूट में दिक्कत होने पर **10 सेकंड में Auto-Rollback** कर देता है।
- **Native Android बदलाव (Capacitor plugins, permissions, icons, package.json dependencies):**
  - GitHub Actions `android-apk.yml` (Node.js 24 + Java 21) अपने आप नया `versionCode` और `versionName` बढ़ाकर **Signed APK** बनाता है।
  - APK Download Location:
    - **GitHub Actions Artifacts:** `https://github.com/<OWNER>/<REPO>/actions` (30 दिन के लिए उपलब्ध)
    - **GitHub Releases (Signed APKs):** `https://github.com/<OWNER>/<REPO>/releases/latest`
- **मैन्युअल APK बिल्ड:** GitHub → **Actions** → **Build TrackMyBus Android APK** → **Run workflow**।
