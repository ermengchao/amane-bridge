import { expect, test } from "bun:test";
import { convert, numberOf, adapter } from "./adapter";

const row = { number: "TEST-123", release: "2022-05-10", studio: "Example" };
test("normalization preserves leading zeroes and rejects partial matches", () => {
  expect(numberOf("test 0123")).toBe("TEST-0123");
  expect(numberOf("test123")).toBe("TEST-123");
  expect(numberOf("TEST-123 extra")).toBeNull();
});
test("stable scene ID independent of title and studio", () => {
  expect(convert(row).foreignIds).toEqual(convert({ ...row, studio: "Other" }).foreignIds);
  expect(convert(row).foreignIds).not.toEqual(convert({ ...row, number: "TEST-124" }).foreignIds);
  expect(() => convert({ ...row, release: "2022-02-30" })).toThrow();
});
test("authenticated search, exact filter and detail refresh", async () => {
  const amane = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const q = new URL(req.url);
      if (req.headers.get("Authorization") !== "Bearer test" || q.pathname !== "/api/metadata")
        return new Response(null, { status: 401 });
      return Response.json({ items: [row, { ...row, number: "TEST-1230" }] });
    },
  });
  try {
    const handle = adapter(amane.url.href, "test", ":memory:");
    async function read(path: string) {
      return (await handle(new Request("http://fixture/v4/scene/" + path))).json();
    }
    const results = await read("search?q=test-123");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("TEST-123");
    expect(await read(results[0].foreignIds.stashId)).toEqual(results[0]);
    expect(await read("search?q=TEST-125")).toEqual([]);
  } finally {
    amane.stop(true);
  }
});
