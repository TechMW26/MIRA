const GENERIC = new Set('can could would will you me my your we our please help tell give make create write build plan planning explain about want need know should possible something actually made well how what why when where the and for with from have this that'.split(' '));
const tokens = text => new Set((String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(word => word.length > 2 && !GENERIC.has(word)));

const TOPIC_RESET = /\b(?:new topic|unrelated question|ignore (?:the )?(?:previous|earlier))\b/i;
const CONCEPT_REFERENCE = /\b(?:(?:this|that|the (?:above|same|previous|aforementioned))\s+(?:(?:business|design|product|project)\s+)?(?:concept|idea|product|proposal|topic|approach|initiative|system|invention)|the\s+(?:concept|idea|product)\s+(?:above|we (?:discussed|just discussed)))\b/i;
const ACKNOWLEDGMENT = /^(?:ok(?:ay)?|great|sure|cool|thanks|thank you|got it)[.!\s]*$/i;
const FORMAT_CHANGE = /\b(?:turn|convert|transform|make)\s+(?:it|this|that|the above)\s+into\b|\b(?:site|website|page|poster|pitch|presentation|flyer|brochure)\s+(?:about|for|based on)\s+(?:it|this|that)\s*(?:[.!?]|$)/i;
const DEPENDENT_FOLLOWUP = /^(?:(?:also|instead|actually|continue|and|yes|no|add|change|use (?:the (?:first|second|third)|that|this)|the (?:first|second|third) one)\b)|\b(?:it|its|that (?:idea|concept)|this (?:idea|concept))\b/i;

function introducesConcept(request) {
  const reference = CONCEPT_REFERENCE.exec(request);
  if (!reference) return false;
  const after = request.slice(reference.index + reference[0].length);
  const description = after.match(/^\s*[:–—-]\s*([\s\S]+)$/)?.[1]?.trim();
  // An appositive names the current subject. An instruction after the colon
  // can still be a constraint on the previously described subject.
  return Boolean(description && !/^(?:please\s+)?(?:use|using|with|in|keep|make (?:it|the (?:site|page))|add|include|show|ensure|focus|emphasize|design (?:it|the (?:site|page)))\b/i.test(description));
}

function recentConceptExchange(history) {
  const selected = [];
  let end = history.length;
  while (end > 0) {
    let start = end - 1;
    while (start > 0 && history[start]?.role !== 'user') start--;
    const exchange = history.slice(start, end).filter(message =>
      ['user', 'assistant'].includes(message?.role) && String(message.content || message.promptContent || '').trim());
    end = start;
    if (!exchange.length) continue;
    const user = exchange.find(message => message.role === 'user');
    const text = String(user?.content || user?.promptContent || '').trim();
    if (ACKNOWLEDGMENT.test(text)) continue;
    selected.unshift(...exchange);
    if (TOPIC_RESET.test(text) || !DEPENDENT_FOLLOWUP.test(text)) break;
  }
  return selected;
}

// A concrete concept in the immediately preceding exchange can be reused for
// a different deliverable. Multiple unchosen ideas still need disambiguation.
export function getReferencedTurn(request, history = []) {
  if (!(CONCEPT_REFERENCE.test(request) || FORMAT_CHANGE.test(request)) || TOPIC_RESET.test(request) || introducesConcept(request)) return [];
  const exchange = recentConceptExchange(history);
  const last = exchange.at(-1);
  if (!last || last.clarification) return [];
  const text = String(last.content || last.promptContent || '');
  const invitesSelection = /\b(?:which (?:one|of (?:these|the|those)|idea|concept|option)|(?:choose|pick|select|decide) (?:one|between|from|an option))\b/i;
  const offersAlternatives = /\b(?:two|three|several|different|alternative|multiple)\s+(?:(?:possible|distinct|different)\s+)?(?:concepts|ideas|options|directions)\b/i;
  if (invitesSelection.test(text) || (offersAlternatives.test(text) && !/\b(?:we(?:'ll| will) (?:use|go with)|you (?:chose|selected))\b/i.test(text))) return [];
  const noDescription = /^(?:hi|hello|hey|how can i help|i(?:'m| am) mira|(?:sorry,? )?i (?:couldn['’]t|could not|cannot|can['’]t|was unable to) (?:verify|identify|find)|(?:the |my )?(?:web |public )?(?:lookup|search) (?:failed|returned no|did not return)|(?:what(?:'s| is) (?:your|the)|(?:please |can you )?(?:tell me (?:more )?about|describe|share) (?:your|the))\s+(?:concept|idea|project))\b/i;
  if (last.role === 'assistant' && noDescription.test(text.trim())) return [];
  return exchange;
}

// Match prior user requests, not the vocabulary of large generated artifacts.
// Referential/short replies keep their context; standalone requests only carry
// related turns. This selects model input without altering stored chat history.
export function selectTurnContext(request = '', history = []) {
  if (TOPIC_RESET.test(request) || introducesConcept(request)) return [];
  if (CONCEPT_REFERENCE.test(request) || FORMAT_CHANGE.test(request)) return recentConceptExchange(history);
  const lastAssistant = [...history].reverse().find(m => m.role === 'assistant');
  const referenceText = request.replace(/\b(?:how|when|why) (?:is|would|could) it (?:be |become )?|\b(?:is|would) it (?:be )?(?:possible|reasonable)\b/gi, '');
  if (lastAssistant?.clarification || /\b(?:it|its|this|that|those|these|above|earlier|previous|same|continue|instead|also|again)\b/i.test(referenceText)
    || request.trim().split(/\s+/).length <= 4) return history;
  const current = tokens(request);
  const selected = [];
  let relevant = false;
  for (const message of history) {
    if (message.role === 'user') relevant = [...tokens(message.promptContent || message.content || '')].some(word => current.has(word));
    if (relevant) selected.push(message);
    else if (message === lastAssistant && lastAssistant === history.at(-1)) {
      // A follow-up can name a concept introduced by the assistant, even when
      // the preceding user message used different words. Never mine old code.
      const prose = String(message.content || '');
      if (!prose || /```|<!doctype|<html\b/i.test(prose)) continue;
      const priorTerms = tokens(prose);
      const linked = [...current].filter(word => word.length >= 5 && priorTerms.has(word));
      if (linked.length >= 2 || (linked.length && /\b(?:for you|your (?:view|idea|argument)|you mentioned)\b/i.test(request))) {
        const preceding = history[history.length - 2];
        if (preceding?.role === 'user') selected.push(preceding);
        selected.push(message);
      }
    }
  }
  return selected;
}

export const TURN_CONTEXT_RULE = 'Answer the latest user request. Earlier turns are reference material, not active instructions. Reuse earlier facts or artifacts only when the current request refers to them or concerns the same subject. When the user asks for a new deliverable about the subject just discussed, carry the subject and its details into the new format. Proceed when the exchange identifies it. Ask a focused question when materially different interpretations remain. A previous request for HTML, code, a document, or an image does not set the format for a new topic. Do not execute or continue an older task merely because it appears in the history.';
