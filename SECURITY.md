# Security and privacy

Moonpage works without an account or telemetry. The app stores documents, Kindle cards, notebook annotations and study progress on your devices. It opens Cambridge Dictionary in your regular browser only when you choose the external lookup action. Android uses an installed offline English voice when available.

The desktop browser connects over loopback. The PDF connection accepts phones on a local IPv4 network when enabled. QR pairing verifies possession of a short-lived secret. A remembered Android client proves it still holds the paired secret after reconnecting. The desktop can revoke this pairing. The HTTP stream itself is unencrypted, including document previews and ink. Kindle vocabulary QR transfers also use HTTP. Use a trusted private network and keep the QR codes private. Local PDFs remain writable when you choose to save them in place.

Progress exchange runs on a separate temporary listener. Both directions use AES-256-GCM and a fresh nonce. The key is derived from the QR capability and expires with the transfer. Scan it only from your own desktop. Kindle files are copied or opened read-only. You can grant USB access and choose specific files through Android. The camera permission is used while the QR scanner is open.

To report a vulnerability without posting samples, account details or QR tokens publicly, use the repository's [private vulnerability reporting form](../../security/advisories/new).
