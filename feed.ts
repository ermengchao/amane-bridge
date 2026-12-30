export const titles = [
  "TEST-123.2160p.WEB-DL.H265-GRP",
  "TEST-124.2160p.WEB-DL.H265-GRP",
  "TEST-123.720p.WEB-DL.H264-GRP",
];
export function feed(url: URL) {
  const caps =
    '<caps><server version="1.0" title="Test"/><limits max="100" default="100"/><searching><search available="yes" supportedParams="q"/></searching><categories><category id="6000" name="XXX"/></categories></caps>';
  const entries = titles.map((t, i) => {
    const hash = String(i + 1).repeat(40);
    const uri = "magnet:?xt=urn:btih:" + hash;
    return `<item><title>${t}</title><guid isPermaLink="false">${hash}</guid><pubDate>${new Date(Date.now() - 86400000).toUTCString()}</pubDate><link>${uri}</link><size>1900000000</size><category>6000</category><enclosure url="${uri}" length="1900000000" type="application/x-bittorrent"/><torznab:attr name="category" value="6000"/><torznab:attr name="seeders" value="8"/><torznab:attr name="peers" value="10"/><torznab:attr name="infohash" value="${hash}"/><torznab:attr name="magneturl" value="${uri}"/></item>`;
  });
  return new Response(
    url.searchParams.get("t") === "caps"
      ? caps
      : '<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><title>Test</title>' +
        entries.join("") +
        "</channel></rss>",
    { headers: { "Content-Type": "application/xml" } },
  );
}
