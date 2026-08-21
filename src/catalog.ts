export type CatalogModel = {
  id: string
  ownedBy?: string
}

export type ModelProtocolCatalog = Record<
  string,
  {
    npm?: string
    models: Record<string, string>
  }
>

export type ModelFilter = {
  include?: string[]
  exclude?: string[]
}

type CatalogResponse = {
  data?: unknown
}

export function normalizeBaseURL(value: string) {
  const url = new URL(value)
  const pathname = url.pathname.replace(/\/+$/, "")
  url.pathname = pathname.endsWith("/v1") ? pathname : `${pathname}/v1`
  return url.toString().replace(/\/$/, "")
}

export function parseCatalog(input: unknown): CatalogModel[] {
  if (!isRecord(input)) throw new Error("CLIProxyAPI returned a non-object model catalog")

  const response: CatalogResponse = input
  if (!Array.isArray(response.data)) throw new Error("CLIProxyAPI model catalog is missing the data array")

  const models = response.data
    .map((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || item.id.trim() === "") return
      return {
        id: item.id,
        ...(typeof item.owned_by === "string" ? { ownedBy: item.owned_by } : {}),
      }
    })
    .filter((item): item is CatalogModel => item !== undefined)

  if (models.length === 0) throw new Error("CLIProxyAPI returned no usable models")

  const unique = new Map<string, CatalogModel>()
  for (const model of models) {
    if (!unique.has(model.id)) unique.set(model.id, model)
  }
  return [...unique.values()]
}

export async function discoverModels(input: {
  baseURL: string
  apiKey?: string
  timeoutMs: number
  fetcher?: typeof fetch
}) {
  const response = await (input.fetcher ?? fetch)(`${input.baseURL}/models`, {
    headers: input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : undefined,
    signal: AbortSignal.timeout(input.timeoutMs),
  })

  if (!response.ok) {
    const detail = (await response.text()).trim().slice(0, 300)
    throw new Error(
      `CLIProxyAPI model discovery failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    )
  }

  return parseCatalog(await response.json())
}

export function parseModelProtocolCatalog(input: unknown): ModelProtocolCatalog {
  if (!isRecord(input)) throw new Error("Model metadata service returned a non-object catalog")

  return Object.fromEntries(
    Object.entries(input).flatMap(([providerID, provider]) => {
      if (!isRecord(provider)) return []

      const models = Object.fromEntries(
        Object.entries(isRecord(provider.models) ? provider.models : {}).flatMap(([modelID, model]) => {
          if (!isRecord(model) || !isRecord(model.provider) || typeof model.provider.npm !== "string") {
            return []
          }
          return [[modelID, model.provider.npm]]
        }),
      )

      const npm = typeof provider.npm === "string" ? provider.npm : undefined
      return npm || Object.keys(models).length > 0
        ? [[providerID, { ...(npm ? { npm } : {}), models }]]
        : []
    }),
  )
}

export async function discoverModelProtocols(input: {
  url: string
  timeoutMs: number
  fetcher?: typeof fetch
}) {
  const response = await (input.fetcher ?? fetch)(input.url, {
    signal: AbortSignal.timeout(input.timeoutMs),
  })

  if (!response.ok) {
    const detail = (await response.text()).trim().slice(0, 300)
    throw new Error(
      `Model protocol discovery failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    )
  }

  return parseModelProtocolCatalog(await response.json())
}

export function filterModels(models: CatalogModel[], filter: ModelFilter): CatalogModel[] {
  const include = nonEmpty(filter.include)
  const exclude = nonEmpty(filter.exclude)
  if (!include && !exclude) return models

  const includeRE = include ? include.map(globToRegExp) : []
  const excludeRE = exclude ? exclude.map(globToRegExp) : []

  return models.filter((model) => {
    if (include && !includeRE.some((re) => re.test(model.id))) return false
    if (excludeRE.some((re) => re.test(model.id))) return false
    return true
  })
}

export function hasModelFilter(filter: ModelFilter): boolean {
  return nonEmpty(filter.include) !== undefined || nonEmpty(filter.exclude) !== undefined
}

export function globToRegExp(pattern: string): RegExp {
  let source = ""
  for (const char of pattern) {
    if (char === "*") {
      source += ".*"
    } else if (char === "?") {
      source += "."
    } else {
      source += escapeRegExpChar(char)
    }
  }
  return new RegExp(`^${source}$`)
}

function nonEmpty(values: string[] | undefined): string[] | undefined {
  if (!values || values.length === 0) return undefined
  const trimmed = values.map((value) => value.trim()).filter((value) => value !== "")
  return trimmed.length > 0 ? trimmed : undefined
}

function escapeRegExpChar(char: string): string {
  return /^[\^$\\.*+?()\[\]{}|\/]$/.test(char) ? `\\${char}` : char
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
