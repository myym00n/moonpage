# Moonpage

[Русский](README.ru.md) · [Download for Windows and Android](https://github.com/myym00n/moonpage/releases/latest)

Moonpage is an open-source app for studying words from Kindle books and practicing English irregular verbs.

- **Kindle Vocabulary** imports words from a Kindle over USB or from a copy of `vocab.db`. Review the selection before saving, edit notes and categories, or add your own words. Practice with flashcards, multiple choice, typed answers and sentences from books. Review scheduling uses spaced repetition. The Kindle module includes offline English–Russian and Spanish–Russian dictionaries and accepts custom dictionaries.
- **Kindle Notebook** reads `My Clippings.txt`. Filter highlights, notes and bookmarks, add your own annotations and export selected items as Markdown, JSON or CSV.
- **Irregular Verbs** includes 280 English verbs with all three forms, Russian meanings, sentence practice, short explanations and a review of mistakes.

## Getting started

On Windows x64, run the EXE. Moonpage opens in your browser and stays available in the system tray. Connect your Kindle and open **Импорт с Kindle** to review words. On Android 7.0 or later, install the signed APK and choose a module on the home screen. For QR import, show the code on the PC and scan it inside **Слова Kindle** on Android. Use both apps from this release.

Study data stays on each device. The QR transfer copies Kindle vocabulary on request over the local network. The app reads Kindle files or makes temporary copies. See [Security and privacy](SECURITY.md).

## Build from source

On Windows, create a Python 3.12 virtual environment and install the dependencies.

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt "pyinstaller>=6,<7"
.venv/Scripts/python irregular-verbs/build_assets.py .build/release-learning
.venv/Scripts/python app.py
./build-windows.ps1
```

For Android, place JDK 17+ in `.android-sdk/jdk`, Android 35's platform JAR in `.android-sdk/android-35/android.jar`, and the Android build tools in `.android-sdk/android-15` (the folder name expected by the script). Run `./build-android.ps1 -Python .venv/Scripts/python.exe`. To sign with your own key, set `MOONPAGE_SIGNING_KEY`, `MOONPAGE_SIGNING_ALIAS` and `MOONPAGE_SIGNING_PASSWORD`.

Moonpage source code is available under the [GNU Affero General Public License v3.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dictionary data and bundled libraries.
