export async function api(
  path: string,
  data?: any,
  method = data ? "POST" : "GET",
) {
  const r = await fetch("http://whisparr:6969/api/v3/" + path, {
    method,
    headers: {
      "X-Api-Key": "00000000000000000000000000000001",
      "Content-Type": "application/json",
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  const s = await r.text();
  if (!r.ok) throw Error(path + " " + r.status + " " + s.slice(0, 800));
  return s ? JSON.parse(s) : null;
}
