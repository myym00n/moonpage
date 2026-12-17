# Security and privacy

Moonpage has no account, analytics or cloud storage. Kindle imports, notes, custom dictionaries and study progress are stored locally. Android uses an installed offline voice when available. External dictionary links open in your browser when you choose them and pass the looked-up word to the dictionary provider.

The browser version reads selected files locally. The SQLite database is parsed in a dedicated worker. Study data is kept in browser storage and can be lost when site data is cleared. The standalone HTML includes the dictionaries and requires no server.

Moonpage asks for USB access for the selected Kindle and reads vocabulary and clippings without writing to the reader. You can also choose specific files on your phone. Local exports are written to the file you choose.

If you use the optional local QR importer with an existing companion, Android uses the camera to scan the code. Card data and the fingerprints used to skip duplicates are encrypted with AES-256-GCM. Network addresses, timing and packet sizes remain visible. Anyone with the QR or its complete link can request the offered cards until it expires. Scan a code from a source you trust.

Report vulnerabilities privately through [GitHub](../../security/advisories/new). Keep personal samples and transfer links out of public issues.
