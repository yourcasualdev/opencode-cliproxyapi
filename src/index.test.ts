import { describe, expect, test } from "bun:test"
import type { Config, PluginInput } from "@opencode-ai/plugin"
import { CLIProxyAPIPlugin } from "./index.js"

describe("CLIProxyAPIPlugin", () => {
  test("discovers models and merges the provider into OpenCode config", async () => {
    const requests: Request[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      requests.push(new Request(input, init))
      return Response.json({
        data: [{ id: "gpt-5.6-terra" }, { id: "gemini-3.1-flash-image" }],
      })
    }

    try {
      const logs: unknown[] = []
      const plugin = await CLIProxyAPIPlugin(
        {
          client: {
            app: {
              log: async (input: unknown) => {
                logs.push(input)
                return {}
              },
            },
          },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "gpt-5.6-terra": {
                name: "My Terra",
              },
            },
          },
        },
      }

      await plugin.config?.(config)

      expect(requests).toHaveLength(2)
      const modelRequest = requests.find(
        (request) => request.url === "http://cliproxy.test:8317/v1/models",
      )
      expect(modelRequest?.headers.get("authorization")).toBe("Bearer secret")
      expect(requests.some((request) => request.url === "https://models.dev/api.json")).toBe(true)
      expect(config.provider?.cliproxyapi).toMatchObject({
        name: "CLIProxyAPI",
        npm: "@ai-sdk/openai-compatible",
        env: ["CLIPROXY_API_KEY"],
        options: {
          baseURL: "http://cliproxy.test:8317/v1",
          apiKey: "secret",
        },
        models: {
          "gpt-5.6-terra": {
            name: "My Terra",
          },
          "gemini-3.1-flash-image": {
            name: "Gemini 3.1 Flash Image",
            attachment: true,
            tool_call: false,
          },
        },
      })
      expect(logs).toHaveLength(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("routes models from dynamic catalog protocol metadata", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input) => {
      if (String(input) === "https://models.dev/api.json") {
        return Response.json({
          acme: {
            npm: "@ai-sdk/anthropic",
            models: {
              "model-level-chat": {
                provider: {
                  npm: "@ai-sdk/openai-compatible",
                },
              },
            },
          },
          chat: {
            npm: "@ai-sdk/openai-compatible",
            models: {},
          },
        })
      }

      return Response.json({
        data: [
          { id: "chat-model", owned_by: "chat" },
          { id: "messages-model", owned_by: "acme" },
          { id: "model-level-chat", owned_by: "acme" },
        ],
      })
    }

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: {
            app: {
              log: async () => ({}),
            },
          },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "messages-model": {
                name: "My Messages Model",
              },
            },
          },
        },
      }

      await plugin.config?.(config)

      expect(config.provider?.cliproxyapi?.npm).toBe("@ai-sdk/openai-compatible")
      expect(config.provider?.cliproxyapi?.models?.["chat-model"]?.provider).toBeUndefined()
      expect(config.provider?.cliproxyapi?.models?.["messages-model"]?.name).toBe("My Messages Model")
      expect(config.provider?.cliproxyapi?.models?.["messages-model"]?.provider).toEqual({
        npm: "@ai-sdk/anthropic",
      })
      expect(config.provider?.cliproxyapi?.models?.["model-level-chat"]?.provider).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("keeps discovered models available when protocol metadata is unavailable", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input) => {
      if (String(input) === "https://models.dev/api.json") {
        return Response.json({ error: "unavailable" }, { status: 503 })
      }
      return Response.json({
        data: [{ id: "chat-model", owned_by: "acme" }],
      })
    }

    try {
      const logs: unknown[] = []
      const plugin = await CLIProxyAPIPlugin(
        {
          client: {
            app: {
              log: async (input: unknown) => {
                logs.push(input)
                return {}
              },
            },
          },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
        },
      )
      const config: Config = {}

      await plugin.config?.(config)

      expect(config.provider?.cliproxyapi?.models?.["chat-model"]).toBeDefined()
      expect(logs).toHaveLength(2)
      expect(logs[0]).toMatchObject({
        body: {
          level: "warn",
          message: expect.stringContaining("HTTP 503"),
        },
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("includeModels exposes only matching models", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({
        data: [
          { id: "claude-sonnet-4-6" },
          { id: "claude-opus-4-2" },
          { id: "gpt-5.6-terra" },
        ],
      })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          includeModels: ["claude-*"],
        },
      )
      const config: Config = {}

      await plugin.config?.(config)

      const models = config.provider?.cliproxyapi?.models ?? {}
      expect(Object.keys(models).sort()).toEqual(["claude-opus-4-2", "claude-sonnet-4-6"])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("excludeModels drops matching models and exclude wins over include", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({
        data: [
          { id: "claude-sonnet-4-6" },
          { id: "claude-opus-4-2" },
          { id: "gpt-5.6-terra" },
          { id: "gemini-3.1-flash-image" },
        ],
      })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          includeModels: ["claude-*"],
          excludeModels: ["claude-opus-*", "*-image"],
        },
      )
      const config: Config = {}

      await plugin.config?.(config)

      expect(Object.keys(config.provider?.cliproxyapi?.models ?? {})).toEqual([
        "claude-sonnet-4-6",
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("filtering drops existing overrides for excluded models but keeps included ones", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({
        data: [{ id: "claude-sonnet-4-6" }, { id: "gpt-5.6-terra" }],
      })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          includeModels: ["claude-*"],
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "gpt-5.6-terra": { name: "My Terra" },
              "claude-sonnet-4-6": { name: "My Claude" },
            },
          },
        },
      }

      await plugin.config?.(config)

      const models = config.provider?.cliproxyapi?.models ?? {}
      expect(Object.keys(models).sort()).toEqual(["claude-sonnet-4-6"])
      expect(models["claude-sonnet-4-6"]?.name).toBe("My Claude")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("exclude-only filters keep hand-added models that do not match", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({
        data: [{ id: "claude-sonnet-4-6" }, { id: "gemini-3.1-flash-image" }],
      })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          excludeModels: ["*-image"],
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "my-hand-added-model": { name: "Hand Added" },
              "gemini-3.1-flash-image": { name: "My Image" },
            },
          },
        },
      }

      await plugin.config?.(config)

      const models = config.provider?.cliproxyapi?.models ?? {}
      expect(Object.keys(models).sort()).toEqual(["claude-sonnet-4-6", "my-hand-added-model"])
      expect(models["my-hand-added-model"]?.name).toBe("Hand Added")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("include filters keep matching hand-added models and drop non-matching ones", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({ data: [{ id: "claude-sonnet-4-6" }] })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          includeModels: ["claude-*"],
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "claude-experimental-preview": { name: "Preview" },
              "gpt-5.6-terra": { name: "My Terra" },
            },
          },
        },
      }

      await plugin.config?.(config)

      const models = config.provider?.cliproxyapi?.models ?? {}
      expect(Object.keys(models).sort()).toEqual(["claude-experimental-preview", "claude-sonnet-4-6"])
      expect(models["claude-experimental-preview"]?.name).toBe("Preview")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("filters drop hand-added models that match an exclude pattern", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({ data: [{ id: "claude-sonnet-4-6" }] })

    try {
      const plugin = await CLIProxyAPIPlugin(
        {
          client: { app: { log: async () => ({}) } },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          excludeModels: ["my-hand-added-*"],
        },
      )
      const config: Config = {
        provider: {
          cliproxyapi: {
            models: {
              "my-hand-added-model": { name: "Hand Added" },
            },
          },
        },
      }

      await plugin.config?.(config)

      expect(Object.keys(config.provider?.cliproxyapi?.models ?? {})).toEqual([
        "claude-sonnet-4-6",
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("fails loudly when the filter matches no discovered models", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({ data: [{ id: "claude-sonnet-4-6" }] })

    try {
      const logs: unknown[] = []
      const plugin = await CLIProxyAPIPlugin(
        {
          client: {
            app: {
              log: async (input: unknown) => {
                logs.push(input)
                return {}
              },
            },
          },
        } as PluginInput,
        {
          baseURL: "http://cliproxy.test:8317",
          apiKey: "secret",
          includeModels: ["does-not-exist-*"],
        },
      )
      const config: Config = {}

      await expect(plugin.config?.(config)).rejects.toThrow("matched none of the 1 discovered")

      expect(config.provider?.cliproxyapi).toBeUndefined()
      expect(logs.at(-1)).toMatchObject({
        body: {
          level: "error",
          message: expect.stringContaining("model filter matched none"),
        },
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
