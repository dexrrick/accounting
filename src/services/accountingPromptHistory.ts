import type { ChatMessage } from '../types/accounting';

export function condenseAccountingHistory(
  history: ChatMessage[] | undefined,
  evidenceBound: boolean
): Array<{ role: 'user' | 'assistant'; content: string }> {
  return (history || [])
    .filter(message => message.id !== 'welcome-msg' && message.text && !message.text.startsWith('⚠️ **Processing Error**'))
    .filter(message => !evidenceBound || message.sender === 'user')
    .slice(-4)
    .map(message => {
      if (message.sender === 'user') return { role: 'user', content: message.text };

      const content = message.text
        .replace(/### Double Entry Journal[\s\S]*?(?=#{2,4}\s+|$)/gi, '')
        .replace(/#### 4\. Official Statutory Sources[\s\S]*?(?=#{2,4}\s+|$)/gi, '')
        .replace(/\|[^\n]+\|\n\|[-:| ]+\|\n(?:\|[^\n]+\|\n)+/g, '')
        .trim();
      return {
        role: 'assistant',
        content: content.length > 400 ? content.slice(0, 400) + '... [Prior response condensed]' : content
      };
    });
}
