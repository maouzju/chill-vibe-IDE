export function modelWindow(options: {
  model: string
  apiKey: string
  baseUrl: string
  contextSize?: number
  anthropic?: boolean
}): Promise<{ tokens?: number; source?: string; ceiling?: number }>
