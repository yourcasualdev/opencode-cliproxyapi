import { describe, expect, test } from "bun:test"
import {
  discoverModelProtocols,
  discoverModels,
  filterModels,
  globToRegExp,
  hasModelFilter,
  normalizeBaseURL,
  parseCatalog,
  parseModelProtocolCatalog,
} from "./catalog.js"

describe("normalizeBaseURL", () => {
  test.each([
    ["http://cliproxy.test:8317", "http://cliproxy.test:8317/v1"],
    ["http://cliproxy.test:8317/", "http://cliproxy.test:8317/v1"],
    ["http://cliproxy.test:8317/v1", "http://cliproxy.test:8317/v1"],
    ["https://example.com/proxy/", "https://example.com/proxy/v1"],
  ])("%s becomes %s", (input, expected) => {
    expect(normalizeBaseURL(input)).toBe(expected)
  })
})

describe("parseCatalog", () => {
  test("returns unique valid models", () => {
    expect(
      parseCatalog({
        object: "list",
        data: [
          { id: "gpt-5.6-terra", object: "model", owned_by: "openai" },
          { id: "claude-sonnet-4-6", object: "model" },
          { id: "gpt-5.6-terra", object: "model" },
          { id: "" },
          null,
        ],
      }),
    ).toEqual([
      { id: "gpt-5.6-terra", ownedBy: "openai" },
      { id: "claude-sonnet-4-6" },
    ])
  })

  test("rejects malformed responses", () => {
    expect(() => parseCatalog({ data: {} })).toThrow("missing the data array")
    expect(() => parseCatalog({ data: [] })).toThrow("no usable models")
  })
})

describe("discoverModels", () => {
  test("uses bearer authentication", async () => {
    let authorization = ""
    const models = await discoverModels({
      baseURL: "http://cliproxy.test/v1",
      apiKey: "secret",
      timeoutMs: 1_000,
      fetcher: async (_input, init) => {
        authorization = new Headers(init?.headers).get("authorization") ?? ""
        return Response.json({ data: [{ id: "gemini-3.1-pro-low" }] })
      },
    })

    expect(authorization).toBe("Bearer secret")
    expect(models).toEqual([{ id: "gemini-3.1-pro-low" }])
  })

  test("reports an API error without hiding its useful detail", async () => {
    await expect(
      discoverModels({
        baseURL: "http://cliproxy.test/v1",
        timeoutMs: 1_000,
        fetcher: async () => Response.json({ error: "Missing API key" }, { status: 401 }),
      }),
    ).rejects.toThrow('HTTP 401: {"error":"Missing API key"}')
  })
})

describe("parseModelProtocolCatalog", () => {
  test("indexes provider defaults and model-level SDK overrides", () => {
    expect(
      parseModelProtocolCatalog({
        acme: {
          npm: "@ai-sdk/openai-compatible",
          models: {
            "chat-model": {},
            "messages-model": {
              provider: {
                npm: "@ai-sdk/anthropic",
              },
            },
          },
        },
        malformed: {
          models: [],
        },
      }),
    ).toEqual({
      acme: {
        npm: "@ai-sdk/openai-compatible",
        models: {
          "messages-model": "@ai-sdk/anthropic",
        },
      },
    })
  })

  test("rejects a malformed catalog", () => {
    expect(() => parseModelProtocolCatalog([])).toThrow("non-object catalog")
  })
})

describe("discoverModelProtocols", () => {
  test("fetches protocol metadata from the configured URL", async () => {
    let requestedURL = ""
    const catalog = await discoverModelProtocols({
      url: "https://metadata.test/models.json",
      timeoutMs: 1_000,
      fetcher: async (input) => {
        requestedURL = String(input)
        return Response.json({
          acme: {
            models: {
              "messages-model": {
                provider: {
                  npm: "@ai-sdk/anthropic",
                },
              },
            },
          },
        })
      },
    })

    expect(requestedURL).toBe("https://metadata.test/models.json")
    expect(catalog).toEqual({
      acme: {
        models: {
          "messages-model": "@ai-sdk/anthropic",
        },
      },
    })
  })
})

describe("globToRegExp", () => {
  test.each([
    ["claude-sonnet-4-6", "claude-sonnet-4-6", true],
    ["claude-sonnet-4-6", "claude-sonnet-4-7", false],
    ["claude-*", "claude-sonnet-4-6", true],
    ["claude-*", "gpt-5.6-terra", false],
    ["*-image", "gemini-3.1-flash-image", true],
    ["gpt-5.?-*", "gpt-5.6-terra", true],
    ["gpt-5.?-*", "gpt-5.50-terra", false],
    ["gpt-5.*", "gpt-5.6-terra", true],
  ])("pattern %s against %s => %s", (pattern, value, expected) => {
    expect(globToRegExp(pattern).test(value)).toBe(expected)
  })

  test("escapes regex metacharacters literally", () => {
    expect(globToRegExp("a.b+c").test("a.b+c")).toBe(true)
    expect(globToRegExp("a.b+c").test("axbxc")).toBe(false)
  })

  test("produces unicode-mode-safe sources", () => {
    for (const pattern of ["a.b+c", "x-y_z", "p(q)r", "s[t]u", "v{w}z", "gpt-5.6-terra"]) {
      expect(() => new RegExp(globToRegExp(pattern).source, "u")).not.toThrow()
    }
  })
})

describe("hasModelFilter", () => {
  test("false without patterns or with only blank entries", () => {
    expect(hasModelFilter({})).toBe(false)
    expect(hasModelFilter({ include: [], exclude: [] })).toBe(false)
    expect(hasModelFilter({ include: ["", "  "] })).toBe(false)
    expect(hasModelFilter({ include: undefined, exclude: ["   "] })).toBe(false)
  })

  test("true when any pattern survives trimming", () => {
    expect(hasModelFilter({ include: ["claude-*"] })).toBe(true)
    expect(hasModelFilter({ exclude: ["*-image"] })).toBe(true)
    expect(hasModelFilter({ include: ["  "], exclude: ["gpt-*"] })).toBe(true)
  })
})

describe("filterModels", () => {
  const models = [
    { id: "claude-sonnet-4-6", ownedBy: "anthropic" },
    { id: "claude-opus-4-2", ownedBy: "anthropic" },
    { id: "gpt-5.6-terra" },
    { id: "gpt-5.6-mini" },
    { id: "gemini-3.1-flash-image" },
  ]

  test("returns the catalog unchanged when no filter is provided", () => {
    expect(filterModels(models, {})).toBe(models)
    expect(filterModels(models, { include: [], exclude: [] })).toBe(models)
  })

  test("include keeps only matching models and preserves metadata", () => {
    expect(filterModels(models, { include: ["claude-*"] })).toEqual([
      { id: "claude-sonnet-4-6", ownedBy: "anthropic" },
      { id: "claude-opus-4-2", ownedBy: "anthropic" },
    ])
  })

  test("exclude removes matching models", () => {
    expect(filterModels(models, { exclude: ["*-image", "gpt-5.6-mini"] })).toEqual([
      { id: "claude-sonnet-4-6", ownedBy: "anthropic" },
      { id: "claude-opus-4-2", ownedBy: "anthropic" },
      { id: "gpt-5.6-terra" },
    ])
  })

  test("exclude wins when a model matches both include and exclude", () => {
    expect(
      filterModels(models, { include: ["claude-*"], exclude: ["claude-opus-*"] }),
    ).toEqual([{ id: "claude-sonnet-4-6", ownedBy: "anthropic" }])
  })

  test("ignores empty or whitespace-only filter entries", () => {
    expect(filterModels(models, { include: ["", "  ", "gpt-5.6-terra"] })).toEqual([
      { id: "gpt-5.6-terra" },
    ])
  })

  test("returns an empty array when nothing matches", () => {
    expect(filterModels(models, { include: ["does-not-exist"] })).toEqual([])
  })
})
