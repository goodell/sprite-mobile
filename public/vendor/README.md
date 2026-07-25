# Vendored third-party files

## purify.min.js — DOMPurify 3.4.11

Used by `app.js` to sanitize Claude's markdown output before it is inserted into
the DOM. See `renderMarkdown()` in `app.js`.

Vendored rather than loaded from a CDN so that the sanitizer cannot be swapped
out by a compromised or hijacked CDN, and so it stays available offline for the
PWA shell.

- Upstream: https://github.com/cure53/DOMPurify (Apache-2.0 / MPL-2.0)
- Source of this copy: `https://cdn.jsdelivr.net/npm/dompurify@3.4.11/dist/purify.min.js`
- Size: 28438 bytes
- Integrity: `sha512-lBPWWUhZJjVB3av+jFeCwgle3o8VaQIQu867R9fZh4HlNdPl/9/jeGVayR4BEV635JFXnVecK52KIBEu7UH9Ug==`

The hash above matches the SRI value published for `purify.min.js` at version
3.4.11 by the cdnjs API, and the file is byte-identical to the copies served by
jsDelivr and unpkg (both of which serve the npm artifact directly).

Note that the file cdnjs *serves* is the same content minus the trailing
newline, so its hash differs from the SRI value cdnjs itself publishes. The npm
artifact vendored here is the one that matches.

### Updating

```bash
V=<new-version>
curl -fsSL "https://cdn.jsdelivr.net/npm/dompurify@$V/dist/purify.min.js" -o public/vendor/purify.min.js
# Confirm against the published SRI before committing:
echo "sha512-$(openssl dgst -sha512 -binary public/vendor/purify.min.js | openssl base64 -A)"
curl -fsSL "https://api.cdnjs.com/libraries/dompurify/$V?fields=sri"
```

Bump `CACHE_VERSION` in `public/sw.js` after updating so clients pick up the new
file.
