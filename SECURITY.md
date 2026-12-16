# Security and privacy

Moonpage has no account, analytics or cloud storage. Kindle imports, notes, custom dictionaries and study progress are stored locally. Android uses the installed offline voice when available. External dictionary links open in your browser when you choose them and pass the looked-up word to the dictionary provider.

On Windows the browser interface listens on loopback. A per-launch random key opens the browser session. The server checks the request host and the origin of write requests. USB import reads Kindle files or copies them to a temporary directory for parsing.

Showing a Kindle QR code starts a temporary local IPv4 listener. It closes when you stop sharing, quit Moonpage or the code expires after ten minutes. An AES-256-GCM key is derived from the random secret in the QR code. Both the card data and the fingerprints used to skip duplicates are encrypted and authenticated. Network addresses, timing and packet sizes remain visible. Anyone with the QR or its complete link can request the offered Kindle cards until it expires. Share it on a trusted network and scan it inside Moonpage. The clipboard retains a manually copied transfer link until replaced or cleared.

Android asks for camera access for QR scanning and USB access for the selected Kindle. The application stores its data in its own sandbox. Local exports are written to the file you choose.

Report vulnerabilities privately through [GitHub](../../security/advisories/new). Keep personal samples and transfer links out of public issues.
