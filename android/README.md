# getxmatch for Android

A small native Android app (about 30 KB) that opens the live site **https://getxmatch.com** full screen.
Because it loads the live site, every deploy to the server shows up in the app straight away.
You only rebuild the APK when you change the app itself: its name, icon, URL or permissions.

## What the app does
- Opens `https://getxmatch.com/`. Links on getxmatch.com and its subdomains stay in the app; other links open in the phone's browser.
- Keeps users logged in, because cookies are saved between launches.
- Photo and file uploads use the phone's file and gallery picker.
- Video calls and voice notes work. The phone asks for camera and microphone permission the first time.
- YouTube and other videos can play full screen.
- The phone's back button goes back a page and exits on the first page.
- Downloads, such as QR codes, are saved to the phone's Downloads folder.
- getxmatch.com links in WhatsApp, email and other apps can open in the app.
- With no internet, the app shows an offline page with a "Try again" button.

**Known limitation:** web push notifications do not work inside an Android WebView.
Real notifications need Firebase Cloud Messaging, or the app has to be rebuilt as a Trusted Web Activity.

## Configure
| What | Where |
|---|---|
| Site URL the app opens | `res/values/strings.xml` → `app_url` |
| Domain that stays in-app | `res/values/strings.xml` → `app_host` |
| App name | `res/values/strings.xml` → `app_name` |
| Icon | `res/mipmap-*/ic_launcher.png` |
| Colours | `res/values/styles.xml` |
| Version (bump before each update) | top of `build.ps1` → `$versionCode`, `$versionName` |

## Build (Windows)
Requirements:
- The Android SDK, at `%LOCALAPPDATA%\Android\Sdk`. It is already on this PC.
- A JDK 17 or newer, in `JAVA_HOME` or unpacked into `android\.jdk\`.

```powershell
powershell -ExecutionPolicy Bypass -File C:\getxmatch\android\build.ps1
```
The build creates `android\getxmatch.apk`.

The first build also creates the signing key `getxmatch-release.jks` and its password file `keystore.properties`.
**Back up both files.** Every future update must be signed with the same key, or phones will refuse to install the update over the old version.

## Install on your phone

### Option A: copy the APK (no cable setup)
1. Send `getxmatch.apk` to your phone by Google Drive, WhatsApp to yourself, email or USB file copy.
2. On the phone, tap the file in **Files › Downloads**, or tap it in the chat.
3. Android asks to allow installs from that app: tap **Settings › Allow from this source** and go back.
4. Tap **Install**. If Play Protect warns about an unknown app, tap **More details › Install anyway**.
   This is normal for apps that don't come from the Play Store.
5. Open **getxmatch** from the home screen and log in.

### Option B: USB cable, one command
1. On the phone, open **Settings › About phone** and tap **Build number** 7 times to turn on Developer options.
2. Go to **Settings › System › Developer options** and turn on **USB debugging**.
3. Connect the phone by USB. Tap **Allow** on the "Allow USB debugging?" prompt.
4. Run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\getxmatch\android\build.ps1 -Install
   ```
   This builds the APK, installs it and opens the app.

## Updating the app later
1. Bump `$versionCode` (for example 1 → 2) and `$versionName` in `build.ps1`.
2. Rebuild.
3. Install the new APK the same way. It replaces the old app and keeps the user logged in.
