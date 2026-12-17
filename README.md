# Moonpage

## [Download the latest Android APK](https://github.com/myym00n/moonpage/releases/latest)

For Android 7.0 and up. [Русский](README.ru.md)

Moonpage is an open-source Android app for learning vocabulary from Kindle books and practicing English irregular verbs.

- **Kindle Vocabulary** turns words from your books into flashcards. Review the import before saving, organize words with categories, add notes and practice with spaced repetition, typed answers and sentences from books. Includes offline English–Russian and Spanish–Russian dictionaries and supports custom dictionaries.
- **Kindle Notebook** opens `My Clippings.txt`. Filter highlights, notes and bookmarks, add your own annotations and export selected entries as Markdown, JSON or CSV.
- **Irregular Verbs** includes 280 English verbs with all three forms, Russian meanings, sentence exercises and short explanations. Review mistakes separately.

## Import directly on Android

Connect your Kindle to your phone with a USB data cable or OTG adapter. In **Слова Kindle** or **Блокнот Kindle**, tap **Прочитать Kindle по USB** and grant access to the reader. If your device setup does not support direct USB import, open a copy of `vocab.db` or `My Clippings.txt` from your phone instead.

Import reads Kindle files. Cards, notes and study progress are stored on your phone. [Security and privacy](SECURITY.md)

## Build the Android APK from source

Use Python 3, JDK 17 or newer, the Android 35 platform and Android SDK build tools with `aapt2`, `d8`, `zipalign` and `apksigner`. The current PowerShell build script expects the JDK under `.android-sdk/jdk`, the platform JAR at `.android-sdk/android-35/android.jar`, and the build tools under `.android-sdk/android-15`.

```powershell
./build-android.ps1 -Python python
```

This produces an unsigned APK unless you set `MOONPAGE_SIGNING_KEY`, `MOONPAGE_SIGNING_ALIAS` and `MOONPAGE_SIGNING_PASSWORD` for your own key.

Moonpage source code is available under the [GNU Affero General Public License v3.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dictionary data and bundled libraries.
