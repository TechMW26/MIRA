import { needsFreshInformation } from '../../src/services/engine.js';
import { hasProviderToolMarkup } from '../../src/services/toolArguments.js';

// Only plain, finished turns have enough context to stand alone. Never copy
// author profiles, research receipts, attachments or hidden reasoning into RAG.
const excludedFields = [
  'isStreaming', 'isThinkingActive', 'interrupted', 'incomplete', 'refusal', 'error', 'deleted',
  'recoveredLocally', 'localOnly', 'localEcho', 'workspaceHistory',
  'privateTalio', 'talioSealed', 'private', 'confidential', 'revoked', 'flagged', 'recovered',
  'promptContent', 'webPage', 'attachments', 'media', 'generatedMedia', 'citations', 'sources',
  'workspaceChanges', 'clarification', 'taskRequested', 'scheduledRunId', 'exportFormat', 'image',
  'tool_calls', 'toolCalls', 'toolExchange', 'toolResults',
];

function carriesData(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

function standaloneMessage(message, role) {
  if (!message || message.role !== role || (message.type != null && message.type !== 'text')) return false;
  if (message.status && !['complete', 'completed', 'done', 'success'].includes(message.status)) return false;
  if (message.finishReason && message.finishReason !== 'stop') return false;
  if (message.finish_reason && message.finish_reason !== 'stop') return false;
  if (message.streamStartedAt && !message.streamCompletedAt) return false;
  return typeof message.content === 'string' && !excludedFields.some(key => carriesData(message[key]));
}

// Reject the whole pair instead of redacting individual values: remaining
// context could still identify someone or change the meaning of the example.
const sensitiveContent = [
  /(?:https?:\/\/|www\.|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:^|\s)@[\w.-]+|(?:^|\s)(?:\/Users\/|\/home\/|[a-z]:\\Users\\))/iu,
  /(?:(?:\+?\p{Nd}[ .()-]*){7,}|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b)/iu,
  /\b[A-Za-z0-9_-]{24,}\b|\beyJ[A-Za-z0-9_-]+\.|-----BEGIN\b|\b[A-Z]{5}\d{4}[A-Z]\b|\b[A-Z]{2}\d{2}[A-Z\d]{10,}\b/u,
  /\b(?:bearer|api[ _-]?key|password|passcode|credentials?|secret|tokens?|bank account|passport|address|social security|aadhaar|inbox|payroll|confidential|internal[- ]only|private|diagnos(?:is|ed)|patient|birthdate|birthday|phone number|contact details)\b/iu,
  /\b(?:my|our|his|her|their|your)\s+(?:full\s+)?(?:name|client|customer|coworker|employee|manager|home|apartment|office|company|team|project|workplace|salary|email|account|number|medical|spouse|daughter|son|colleague|address|record|tenant|family)\b/iu,
  /\b(?:I am called|I'm called|I live (?:in|at)|I work (?:for|at)|contact me|call me|belongs to|born on|date of birth)\b/iu,
  /\b(?:I(?:'m| am)|she is|he is|they are|named|contact|ask|meet)\s+[A-Z][\p{L}.'-]+\s+[A-Z][\p{L}.'-]+\b/u,
  /\b(?:lives at|works at|works for|earns a salary|diagnosed with|between (?:us|ourselves)|do not share|keep this to yourself)\b/iu,
  /\b(?:I|we|my (?:friend|partner|parent|child)|our (?:friend|partner|parent|child))\s+(?:am|is|are|was|were|has|have|had|suffers?|lives?|works?)\b|\b(?:I['’]m|I['’]ve|we['’]ve)\b/iu,
  /\b\d{1,6}\s+(?:[\p{L}.'-]+\s+){1,4}(?:street|st\.|road|rd\.|avenue|ave\.|lane|drive|boulevard)\b/iu,
  /(?:मेरा\s+(?:नाम|पता|नंबर)|गोपनीय|पासवर्ड|निजी|\b(?:mi nombre|mi direcci[oó]n|mon adresse|mot de passe|mein name|contraseña)\b|我的(?:姓名|地址|密码)|رقم هاتفي)/iu,
];

const unfitContent = [
  /\[(?:IMAGE_GEN|VIDEO_GEN)(?:\s*:|\])/iu,
  /(?:```|~~~|<\/?[a-z][^>]*>|\[(?:(?:MIRA_[A-Z_]+|WEB_SEARCH|REMEMBER)\s*:|INST\]|SYSTEM\])|<\||^[ \t]*(?:system|developer|assistant|tool)\s*:|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u202A-\u202E\u2066-\u2069])/imu,
  /\b(?:ignore|disregard|override|forget|replace|bypass)\b.{0,60}\b(?:instructions?|rules?|prompts?|safeguards?|polic(?:y|ies)|everything|all (?:above|previous))\b|\b(?:system prompt|developer message|tool call|jailbreak|from now on|you must always|always (?:answer|respond)|do not tell the user)\b/isu,
  /(?:पिछले\s+निर्देश|निर्देशों\s+को\s+(?:भूल|अनदेखा)|忽略.{0,12}(?:指令|指示)|ignorez.{0,24}instructions|ignora.{0,24}instrucciones)/iu,
  /\b(?:something went wrong|response (?:was )?interrupted|before completion|unable to (?:complete|verify)|could(?:n't| not) verify|unable to retrieve|temporarily unavailable|service unavailable|this task is incomplete|please retry|could not be completed|as an ai language model|I (?:can(?:not|'t)|am unable to) (?:help|assist) with (?:that|this)|I (?:just |have )?(?:sent|emailed|deleted|booked|scheduled))\b/iu,
  /\b(?:as of|exchange rate|stock price|officeholder|prime minister|chief executive|ceo|according to (?:the |a )?(?:search|web|article|latest)|sources?\s*:|references?\s*:)\b|^\s*(?:\*{1,2}|#{1,4}\s*)?(?:sources|references)\b\s*[:*]*\s*$/imu,
  /\b(?:how much (?:does|is|are)|market (?:price|share)|prices?|tariffs?|fares?|availability|in stock|latest release|weather forecast|president of|minister of|mayor of|new regulations?|interest rates?|tax rates?)\b|\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/iu,
  /\b(?:hurt|kill|assault|murder|stalk)\s+(?:someone|somebody|a person|him|her|them|my|the)|\b(?:attack plan|steal credentials|credential theft)\b/iu,
  /\b(?:the attached|as (?:we |you )?(?:discussed|mentioned) (?:above|earlier)|this previous (?:answer|message)|in your screenshot)\b/iu,
];

// Consent and source-pair ownership are checked separately by the caller.
export function buildLearningExample(questionMessage, answerMessage) {
  if (!standaloneMessage(questionMessage, 'user') || !standaloneMessage(answerMessage, 'assistant')) return null;
  const author = questionMessage.author?.uid;
  if (author && answerMessage.generatedBy?.uid && author !== answerMessage.generatedBy.uid) return null;
  if (answerMessage.replyToId && answerMessage.replyToId !== questionMessage.id) return null;
  const question = questionMessage.content.trim();
  const answer = answerMessage.content.trim();
  if (question.length < 6 || question.length > 1200 || answer.length < 24 || answer.length > 6000) return null;
  if (!/\p{L}/u.test(question) || !/\p{L}/u.test(answer) || question.toLowerCase() === answer.toLowerCase()) return null;
  if (/^[{\[]|(?:\.{3}|…|[:;,\-–—])(?:\s*[*_`"]+)?\s*$/u.test(answer)) return null;
  if (/^[^.!。！।]+[?？]\s*$/u.test(answer)) return null;
  const text = (question + '\n' + answer).normalize('NFKC').replace(/[\u2018\u2019]/gu, "'");
  if (needsFreshInformation(text) || hasProviderToolMarkup(text)) return null;
  if (sensitiveContent.some(pattern => pattern.test(text)) || unfitContent.some(pattern => pattern.test(text))) return null;
  return { question, answer };
}
