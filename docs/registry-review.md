# Reviewing the Singapore source registry

Run `npm run dev -- --host 127.0.0.1` on a trusted workstation. Open the printed loopback address with `?review=registry` appended, then choose the database icon in the header. The production build excludes this panel. There is no hosted reviewer account or shared decision log.

## Review a provision

1. Search the queue by authority, record ID, title or reason. The same provision may need both a content review and a periodic check. It appears once. An elapsed interval alone does not mean legislation changed. Some registry dates are defaults.
2. Open the official page. Check the applicable period, exceptions and party covered. Paste the corresponding current excerpt. The comparison highlights the differing span, ignoring whitespace. A summary may legitimately differ from the official wording.
3. Record the reviewer name and reason, including any change to rates, conditions or effective dates. Approve, reject or defer the review locally. Use defer when the official page is unavailable.
4. Use the existing verified update workflow for eligible changes. Other changes require a reviewed registry update and regression tests. Local notes cannot promote evidence or reset review dates.

The upcoming filter lists time-sensitive provisions within 30 days of their review date. It does not shorten or extend their evidence validity. Review notes and pasted excerpts remain in this browser's local storage on the same origin. Clearing storage removes them. Do not paste confidential client details. Keep any required formal approval record separately.

## Integrity

The check compares records against available local hashes. A partial result identifies the number skipped. A match does not prove that an external page is authentic, unchanged or legally current.
