export const FREE_PROVIDER_OPTIONS = {
  groq: {
    label: 'Groq',
    model: 'openai/gpt-oss-20b',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    description: 'Use a Groq Free plan key. Requests count against your Groq limits.'
  },
  openrouter: {
    label: 'OpenRouter',
    model: 'nvidia/nemotron-3.5-super-vl:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    description: 'Uses the free model. OpenRouter applies daily and per-minute limits.'
  }
} as const;

export type FreeProviderType = keyof typeof FREE_PROVIDER_OPTIONS;
export type AIProviderType = 'azure' | 'gemini' | 'openai' | 'offline' | FreeProviderType;

export function isFreeProvider(provider: AIProviderType): provider is FreeProviderType {
  return Object.hasOwn(FREE_PROVIDER_OPTIONS, provider);
}

export interface AzureConfig {
  endpoint: string;        // e.g. "https://my-company.openai.azure.com" or "my-company"
  apiKey: string;          // 32-character Azure secret key
  deploymentName: string;  // e.g. "gpt-4o", "gpt-4o-mini"
  apiVersion: string;      // e.g. "2024-08-01-preview"
}

export interface GeminiConfig {
  apiKey: string;
  model: string;           // "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"
}

export interface OpenAIConfig {
  apiKey: string;
  model: string;           // "gpt-4o", "gpt-4o-mini"
  baseUrl?: string;        // Optional custom proxy e.g. "https://api.openai.com/v1" or local Ollama
}

export interface ProviderSettings {
  activeProvider: AIProviderType;
  azure: AzureConfig;
  gemini: GeminiConfig;
  openai: OpenAIConfig;
  freeProviderKeys?: Partial<Record<FreeProviderType, string>>;
}

export function getOpenAICompatibleConfig(settings: ProviderSettings) {
  const id = settings.activeProvider;
  if (id === 'openai') return { ...settings.openai, id, label: 'OpenAI' };
  if (isFreeProvider(id)) {
    return { ...FREE_PROVIDER_OPTIONS[id], id, apiKey: settings.freeProviderKeys?.[id] || '' };
  }
}

export function getProviderModel(settings: ProviderSettings): string | undefined {
  if (settings.activeProvider === 'azure') return settings.azure?.deploymentName;
  if (settings.activeProvider === 'gemini') return settings.gemini?.model;
  return getOpenAICompatibleConfig(settings)?.model;
}

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  activeProvider: 'azure',
  azure: {
    endpoint: '',
    apiKey: '',
    deploymentName: 'gpt-4o',
    apiVersion: '2024-08-01-preview'
  },
  gemini: {
    apiKey: '',
    model: 'gemini-3.5-flash-lite'
  },
  openai: {
    apiKey: '',
    model: 'gpt-4o'
  }
};

const SETTINGS_STORAGE_KEY = 'app_ai_provider_settings';

export function loadProviderSettings(): ProviderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        activeProvider: parsed.activeProvider || 'azure',
        azure: {
          endpoint: parsed.azure?.endpoint || '',
          apiKey: parsed.azure?.apiKey || '',
          deploymentName: parsed.azure?.deploymentName || 'gpt-4o',
          apiVersion: parsed.azure?.apiVersion || '2024-08-01-preview'
        },
        gemini: {
          apiKey: parsed.gemini?.apiKey ?? localStorage.getItem('gemini_api_key') ?? '',
          model: parsed.gemini?.model || localStorage.getItem('gemini_model') || 'gemini-3.5-flash-lite'
        },
        openai: {
          apiKey: parsed.openai?.apiKey || '',
          model: parsed.openai?.model || 'gpt-4o',
          baseUrl: parsed.openai?.baseUrl || ''
        },
        freeProviderKeys: {
          groq: typeof parsed.freeProviderKeys?.groq === 'string' ? parsed.freeProviderKeys.groq : '',
          openrouter: typeof parsed.freeProviderKeys?.openrouter === 'string' ? parsed.freeProviderKeys.openrouter : ''
        }
      };
    }
  } catch (e) {
    console.warn('Failed to parse saved provider settings:', e);
  }

  // Fallback: migrate existing standalone gemini key if present
  const existingGeminiKey = localStorage.getItem('gemini_api_key') || '';
  const existingGeminiModel = localStorage.getItem('gemini_model') || 'gemini-3.5-flash-lite';
  
  return {
    ...DEFAULT_PROVIDER_SETTINGS,
    activeProvider: existingGeminiKey ? 'gemini' : 'azure',
    gemini: {
      apiKey: existingGeminiKey,
      model: existingGeminiModel
    }
  };
}

export function saveProviderSettings(settings: ProviderSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    // Keep legacy personal keys, but never put a hosted access token in the old API-key slot.
    if (settings.gemini.apiKey && !settings.gemini.apiKey.startsWith('proxy:')) {
      localStorage.setItem('gemini_api_key', settings.gemini.apiKey);
    } else {
      localStorage.removeItem('gemini_api_key');
    }
    localStorage.setItem('gemini_model', settings.gemini.model);
  } catch (e) {
    console.warn('Failed to save provider settings to localStorage:', e);
  }
}
