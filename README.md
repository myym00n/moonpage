# Moonpage

[Русский](README.ru.md) · [Downloads](../../releases/latest) · [License](LICENSE)

Moonpage is an **open-source** app for marking up PDFs from an Android phone and studying English on Android and Windows. The Windows app opens in your browser and stays in the system tray. Study, dictionary lookup and notebook browsing work offline.

## What you can do

- **PDF tablet.** Write with a stylus or finger. Use two fingers to scroll or pinch on the phone. Phone zoom stays independent of the desktop zoom. The desktop has page thumbnails, and you can save annotations into the original PDF. On Android, volume up selects drawing and volume down selects gesture mode. The full-screen toolbar has undo, redo and a full-screen toggle.
- **Irregular verbs.** Study 280 verbs with three forms, Russian meanings and 1,680 translated examples. Choose answers, type them, complete sentences or fill missing cells in the forms table. The bank includes a searchable reference, timed sessions, error review and explanations after each answer.
- **Kindle vocabulary.** Import `vocab.db`, get words from a Kindle over USB where available, or receive new and updated cards from Windows by QR. Use flashcards, EN → RU typing, RU → EN typing or complete a gap in a sentence from the book. The built-in English–Russian dictionary has over 38,000 headwords, with pronunciation and definitions where available. Add your own UTF-8 TSV or CSV (`word`, `translation`, optional `definition`, optional `ipa`). You can open Cambridge Dictionary for a word when online. Reviews use FSRS, and missed cards return sooner.
- **Kindle notebook.** Read `My Clippings.txt` over USB or choose a saved copy. Browse highlights, bookmarks, notes, comments and other entries by book and type. Each entry keeps the original metadata line as well as any parsed author, page, location and date. Add your own annotation and export selected entries as Markdown, JSON or CSV.
- **Progress sync.** On Windows, open **Sync** and show a QR code. Scan it from **Sync** on Android while both devices are on the same local network. Moonpage merges verb and Kindle review progress in both directions. The latest result wins for a question or card, and starred verbs and covered verbs within the same round are combined. Sync exchanges progress. Use **Kindle words** to move cards and **Kindle notebook** to export clippings.
- **Themes.** Choose Light, Dark, Moon or System in the browser modules and the Android learning modules.

## Getting started

1. Download `Moonpage-2.0.0.exe` and `Moonpage-Android-2.0.0.apk` from [Releases](../../releases/latest). Verify the files with `SHA256SUMS.txt`. Windows is x64 and the executable has no Authenticode signature. Android requires version 7.0 or later.
2. Start the EXE. Moonpage opens in your default browser. Use the Moonpage icon in the Windows tray to reopen it or quit.
3. For drawing, open **Connect phone** on the PC and scan its QR in the Android PDF module. Enable the option to keep local connections available if you want Android to rediscover the PC after an address change. Windows may ask whether to allow network connections. If needed, allow private networks for a home Wi-Fi connection. You can also pair in a phone browser with the IP and PIN. The native controls and camera scanner are part of the Android app.
4. For Kindle, use a data-capable USB cable and unlock the device if it asks. Android needs USB host/OTG support to read a connected Kindle. A Kindle or phone can hide files over USB. Open a copy of `vocab.db` or `My Clippings.txt` manually when available, or transfer vocabulary from the PC with the QR inside **Kindle words**. The notebook reads the entries exported by Kindle in `My Clippings.txt`. Kindle may leave some annotations out of that file.

Moonpage reads Kindle files and stores its copies, notes and progress locally. The app does not write to the Kindle. Progress sync uses authenticated encryption, and the QR expires after ten minutes. The PDF connection and the vocabulary transfer use unencrypted HTTP within the local network. Use these two features on a trusted network. Read [Security and privacy](SECURITY.md) for details.

## Build from source

Windows with Python 3.12 and PowerShell 7:

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt
.venv/Scripts/python irregular-verbs/build_assets.py .build/desktop-learn
.venv/Scripts/python app.py
```

To package Windows, install `pyinstaller` into that virtual environment and run `./build-windows.ps1`. For Android, run `./build-android.ps1 -Sdk <directory> -Python <python.exe>`. The SDK directory should contain Android build tools 35.0.0 under `android-15`, the Android 35 platform under `android-35`, and a JDK 21 folder under `jdk`. To sign the APK, set `MOONPAGE_SIGNING_KEY`, `MOONPAGE_SIGNING_ALIAS` and `MOONPAGE_SIGNING_PASSWORD` to your own signing credentials. Without them the script produces an unsigned APK.

The Moonpage program is licensed under the [GNU Affero General Public License v3.0](LICENSE). The dictionary data and bundled dependencies have their own licenses and credits in [Third-party notices](THIRD_PARTY_NOTICES.md).
