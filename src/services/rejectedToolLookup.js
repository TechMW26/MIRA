import { isFactBasedQuestion, needsFreshInformation } from './engine.js';
import { definitionLookupScope, declinesWebResearch } from './retrievalPolicy.js';
import { fallbackSearchQuery } from './searchQuery.js';
import { validatePublicHttpUrl } from './publicWebUrl.js';

// A rejected proposal has no executable arguments. Reconstruct only a public
// lookup from the user's request. Keep private conversation context in the
// answer, outside the public search query.
const sensitive = /\b(?:private|confidential|internal|password|credentials?|api[ _-]?key|access token|bearer|talio|inbox|calendar|attached|uploaded)\b|\b(?:my|our)\b|https?:\/\/|[\w.+-]+@[\w.-]+\.\w+|```|\b[A-Z\d_-]{36,}\b/i;
const requestsAction = /(?:^|[,;.!?]\s*|\b(?:and|then)\s+)(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:send|email|message|post|book|buy|pay|order|delete|remove|update|edit|save|remind|schedule|cancel|run|execute|install|create|make|draw|generate|translate|rewrite|write|draft|summari[sz]e|calculate|compute)\b/i;
const hasReference = /\b(?:it|its|this|that|these|those|they|their|same|previous)\b/i;

export function rejectedToolLookupQuery({ request, history = [], allowSearch, explicitSearch = false, project = false }) {
  const text = String(request || '').trim();
  if (!allowSearch || !text || declinesWebResearch(text) || /\boffline\b/i.test(text) || sensitive.test(text) || requestsAction.test(text)) return '';
  if (!explicitSearch && !needsFreshInformation(text) && !isFactBasedQuestion(text)) return '';

  let anchor = '';
  if (hasReference.test(text)) {
    const previousUser = history.findLastIndex(message => message?.role === 'user');
    const prior = history[previousUser];
    const response = previousUser >= 0 ? history.slice(previousUser + 1).find(message => message?.role === 'assistant') : null;
    // A prior public lookup is safe to reference. Without one, use only a
    // public name explicitly requested by the user in the immediately prior turn.
    const published = response?.media?.articles?.some(source => validatePublicHttpUrl(source?.url));
    if (published && typeof response.media.query === 'string' && !sensitive.test(response.media.query)) {
      anchor = response.media.query;
    } else if (!project && prior && !prior.attachments?.length && !prior.webPage && !sensitive.test(prior.content || '')) {
      anchor = definitionLookupScope(prior.content, { history: history.slice(0, previousUser) }).subject;
    }
  }

  // Search the factual inputs of a comparison. Filler from a long follow-up
  // otherwise counts against each source in searchWeb's relevance ranking.
  const lookup = text
    .replace(/^(?:given|considering|based on)\s+(?:the\s+)?/i, '')
    .replace(/\b(?:don['’]t you think|do you think|would you say|also what if we|what if we|are you able to)\b/gi, ' ')
    .replace(/\b(?:it|this|that)\s+(?:will|would|could|might)\s+be\s+(?=cheaper|more expensive|better|worse)/gi, ' ')
    .replace(/\b(?:integrate|combine|pair|use)\s+(?:it|this|that)\s+with\b/gi, ' ')
    .replace(/[,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  const query = [anchor, fallbackSearchQuery(lookup)].filter(Boolean).join(' ').trim();
  // "How much does it cost?" on its own cannot identify a source. A
  // self-contained question about a market or place can still be researched.
  if (hasReference.test(text) && !anchor && !query.split(/[^\p{L}\p{N}]+/u).some(word =>
    word.length >= 3 && !/^(?:how|much|many|does|costs?|price|prices|what|can|its|the|that|this|which|current|currently|now|today|work|works|more|tell|please|would|could|cheaper)$/i.test(word))) return '';
  return query;
}
