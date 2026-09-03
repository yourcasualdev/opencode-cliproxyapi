import { describe, expect, test } from "bun:test"
import {
  applyGatewayInferenceTelemetry,
  attachGatewayTelemetryToPayload,
  parseGatewayInferenceTelemetry,
  tokensPerSecondFromUsage,
} from "./telemetry.js"

describe("gateway inference telemetry", () => {
  test("copies tok/s and winning model from gateway headers", () => {
    const headers = new Headers({
      "X-CLIProxyAPI-Tokens-Per-Second": "80.5",
      "X-OmniRoute-Model": "winner-model",
      "X-OmniRoute-Response-Cost": "0.0123",
    })
    const got = parseGatewayInferenceTelemetry(headers)
    expect(got.tokensPerSecond).toBe(80.5)
    expect(got.model).toBe("winner-model")
    expect(got.costUsd).toBe(0.0123)
  })

  test("does not invent tok/s from tokens / latency", () => {
    const headers = new Headers({
      "X-OmniRoute-Tokens-Out": "200",
      "X-OmniRoute-Latency-Ms": "2000",
    })
    const got = parseGatewayInferenceTelemetry(headers)
    expect(got.tokensPerSecond).toBeUndefined()
    const payload = attachGatewayTelemetryToPayload(
      { object: "chat.completion", usage: { completion_tokens: 200 } },
      got,
    ) as { usage: { tokens_per_second?: number } }
    expect(payload.usage.tokens_per_second).toBeUndefined()
    expect(tokensPerSecondFromUsage({ completion_tokens: 200, latency_ms: 2000 })).toBeUndefined()
  })

  test("JSON response attach writes usage.tokens_per_second", async () => {
    const response = new Response(
      JSON.stringify({
        object: "chat.completion",
        model: "combo/auto",
        usage: { completion_tokens: 20 },
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "X-CLIProxyAPI-Tokens-Per-Second": "40",
          "X-OmniRoute-Model": "winner",
        },
      },
    )
    const next = await applyGatewayInferenceTelemetry(response)
    const body = JSON.parse(await next.text()) as { model: string; usage: { tokens_per_second: number } }
    expect(body.model).toBe("winner")
    expect(body.usage.tokens_per_second).toBe(40)
  })
})
