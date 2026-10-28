import type { ProviderAdapter, ProviderId } from '../../shared/types.js';
import { mock } from './mock.js';
import { openai, anthropic, gemini } from './native.js';
export { ProviderError } from './common.js';
export function getAdapter(id: ProviderId): ProviderAdapter {
  return { mock, openai, anthropic, gemini }[id];
}
