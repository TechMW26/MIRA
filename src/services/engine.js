import { isAssistantIdentityQuestion } from './contextPolicy.js';

/**
 * MIRA Engine — Intelligent orchestration layer.
 *
 * Responsibilities:
 *  1. Classify the user's intent & complexity.
 *  2. Enhance the system prompt with task-specific directives.
 *  3. Inject reasoning scaffolding for complex queries.
 */

// ── Intent / complexity classification ─────────────────────────
const COMPLEXITY_SIGNALS = {
  high: [
    /\b(explain|analyze|compare|contrast|evaluate|prove|derive|design|architect|optimise|optimize|refactor|debug|implement)\b/i,
    /\b(step[- ]by[- ]step|in[- ]depth|detailed|comprehensive|thorough)\b/i,
    /\b(algorithm|data[- ]structure|system[- ]design|machine[- ]learning|neural|regex|recursion)\b/i,
    /\bwhy\b.*\?/i,
    /\bhow does\b.*\bwork\b/i,
    /```[\s\S]{80,}/,                 // large code block in prompt
    /\b(essay|report|article|paper)\b/i,
  ],
  code: [
    /\b(code|coding|function|class|component|module|api|endpoint|microservice|webhook)\b/i,
    /\b(bug|error|exception|stack[- ]trace|debug|debugging|crash|segfault|memory[- ]leak)\b/i,
    /\b(typescript|javascript|python|react|node|css|html|sql|rust|go|java|swift|kotlin|c\+\+|ruby|php|scala|elixir)\b/i,
    /\b(implement|build|develop|program|scaffold|boilerplate|refactor|optimize)\b/i,
    /```/,
    /\b(fix|patch|PR|pull[- ]request|commit|lint|test|unit[- ]test|e2e|integration[- ]test)\b/i,
    /\b(database|schema|migration|query|ORM|REST|GraphQL|websocket|gRPC)\b/i,
    /\b(docker|kubernetes|CI\/CD|pipeline|terraform|webpack|vite|nginx)\b/i,
    /\b(auth|authentication|authorization|OAuth|JWT|middleware|interceptor)\b/i,
    /\b(frontend|backend|fullstack|full[- ]stack|server[- ]side|client[- ]side)\b/i,
  ],
  creative: [
    /\b(write|draft|compose|poem|story|lyrics|song|script|creative|brainstorm|imagine)\b/i,
  ],
  math: [
    /\b(calculate|solve|equation|integral|derivative|matrix|probability|statistics|proof|theorem)\b/i,
    /[=+\-*/^]{2,}/,
    /\$.*\$/,
  ],
};

// ── Search / Internet detection ────────────────────────────────
const SEARCH_SIGNALS = [
  /\b(latest|recent|current|today|yesterday|this week|this month|this year|right now|rn|breaking)\b/i,
  /\b(news|headlines|updates?|trending)\b/i,
  /\b(price|cost|rate|stock|market|crypto|bitcoin|ethereum)\b/i,
  /\b(weather|forecast|temperature)\b/i,
  /\b(who won|score|results|standings|match|game|tournament)\b/i,
  /\b(release date|when .+ come out|when .+ release|when .+ launch)\b/i,
  /\b(search|google|look up|find out|check online|browse)\b/i,
  /\b(population|gdp|statistics|stats)\b/i,
  /\bhttps?:\/\//i,
  /\b(what is|who is|where is)\b.*\b(now|currently|today|latest)\b/i,
  /\b(how much|how many)\b.*\b(cost|worth|earn)\b/i,
  /\b(202[4-9]|203\d)\b/i,
  /\b(live|real[- ]time|up[- ]to[- ]date|this morning|tonight|yesterday)\b/i,
  /\b(availability|in stock|sold out|shipping|delivery)\b/i,
  /\b(who\s+(makes|manufactures|produces|produced|created|built|developed|owns|founded)|which\s+company|what\s+company|manufacturer|producer|maker|company\s+behind|brand\s+behind|official\s+website)\b/i,
  /\b(law|legal|regulation|regulatory|tax|visa|immigration|medication|drug\s+interaction|dosage|diagnosis|treatment\s+guideline)\b/i,
  /(?:खोजो|सर्च\s*करो|इंटरनेट|वेब\s*पर|ऑनलाइन|ताज़ा|ताजा|आज|अभी|वर्तमान|नवीनतम|कीमत|मौसम|खबर|समाचार|जाँचो|जांचो)/iu,
  /\b(?:buscar|busca|internet|en línea|actual|últim[oa]s?|hoy|precio|clima|noticias)\b/iu,
  /\b(?:rechercher|internet|en ligne|actuel|derni[eè]r|aujourd'hui|prix|météo|actualités)\b/iu,
  /\b(?:suchen|suche|internet|online|aktuell|neueste|heute|preis|wetter|nachrichten|cerca|cercare|ultimo|oggi|prezzo|meteo|notizie|pesquisa|pesquisar|agora|preço|notícias)\b/iu,
  /(?:搜索|查找|网上|互联网|最新|今天|价格|天气|新闻|検索|調べて|インターネット|ウェブ|最新|今日|価格|天気|ニュース|검색|찾아|인터넷|최신|오늘|가격|날씨|뉴스)/u,
  /(?:ابحث|بحث|الإنترنت|الويب|أحدث|اليوم|السعر|الطقس|الأخبار|поиск|найди|интернет|последние|сегодня|цена|погода|новости)/iu,
  /(?:অনুসন্ধান|খুঁজে|ইন্টারনেট|ওয়েব|সর্বশেষ|আজ|দাম|আবহাওয়া|খবর)/u,
];

const FRESH_INFORMATION_SIGNAL = /\b(latest|most recent|newest|current|currently|today|tonight|right now|rn|just announced|breaking|recent|recently|this week|this month|this year|live|real[- ]?time|up[- ]?to[- ]?date|202[5-9]|203\d)\b|(?:ताज़ा|ताजा|आज|अभी|वर्तमान|नवीनतम|इस\s+(?:हफ्ते|महीने|साल))|\b(?:actual|últim[oa]s?|hoy|maintenant|actuel|derni[eè]r|aktuell|neueste|heute|ultimo|oggi|agora)\b|(?:最新|今天|今日|최신|오늘|أحدث|اليوم|последние|сегодня|সর্বশেষ|আজ)/iu;

export function needsFreshInformation(text = '') {
  return FRESH_INFORMATION_SIGNAL.test(String(text || ''));
}

export function shouldUseModelThinking({ complexity = 'low', hasAttachments = false, document = false } = {}) {
  return Boolean(hasAttachments || document || complexity === 'medium' || complexity === 'high');
}

// Investigative research intent — user explicitly wants the assistant to
// go look something up rather than answer from memory.
const RESEARCH_INTENT_SIGNALS = [
  /\b(do\s+some\s+digging|dig\s+(?:into|on|up)|digging\s+(?:into|on)|look\s+(?:into|up)|investigate|research\s+(?:this|that|on|about)|deep\s+dive|background\s+check|find\s+(?:details|info|information)|pull\s+details)\b/i,
  /\b(check\s+(?:what|who)\s+(?:this|that)\s+is|find\s+(?:what|who)\s+(?:this|that)\s+is|verify\s+(?:this|that)|cross[-\s]?check\s+(?:this|that))\b/i,
  /\b(?:find|fetch|gather)\s+(?:me\s+)?(?:more\s+)?(?:info|information|details|background)\b/i,
  /(?:रिसर्च|शोध|गहराई\s+से|पता\s+लगाओ|जानकारी\s+(?:ढूँढो|ढूंढो)|वेब\s+पर\s+(?:खोजो|देखो)|जाँच\s+पड़ताल|जांच\s+पड़ताल)/iu,
  /\b(?:investiga|investigar|recherche approfondie|recherch(?:e|er)|pesquisa|pesquisar)\b/iu,
  /\b(?:recherchieren|untersuchen|ricerca|ricercare|onderzoek|araştır|araştırma)\b/iu,
  /(?:深入研究|调查|研究一下|詳しく調べ|調査|深掘り|심층\s*조사|조사해|연구해|بحث\s+متعمق|ابحث\s+بعمق|تحقق|исследуй|расследуй|проведи\s+исследование|গভীর\s+গবেষণা|তদন্ত)/iu,
];

// Informational intent — user is asking ABOUT a topic. This is the broad
// surface that previously had to be triggered keyword-by-keyword (and missed
// phrasings like "tell me something about X").
const INFO_INTENT_SIGNALS = [
  /\b(tell\s+me\s+(?:something|more|anything|everything|a\s+bit|a\s+little)?\s*about|tell\s+me\s+about)\b/i,
  /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell\s+me|let\s+me\s+know|explain)\s+(?:what|who|when|where|which|how)\b/i,
  /\b(what(?:'s|\s+is|\s+are)|who(?:'s|\s+is|\s+are)|where\s+(?:is|are)|how\s+(?:big|small|tall|old|long|much|many)\s+(?:is|are))\b/i,
  /\b(do\s+you\s+know|have\s+you\s+heard\s+of|ever\s+heard\s+of|familiar\s+with|any\s+idea\s+(?:what|who|where))\b/i,
  /\b(give\s+me\s+(?:some\s+)?(?:info|information|details|background|context)|share\s+(?:info|information|details))\b/i,
  /\b(learn\s+(?:more\s+)?about|teach\s+me\s+about|brief\s+me\s+on|walk\s+me\s+through|overview\s+of|introduce\s+(?:me\s+to)?)\b/i,
  /\b(more\s+about|info\s+(?:on|about)|details?\s+(?:on|about)|background\s+on|context\s+on)\b/i,
];

// Questions whose answer asserts externally checkable facts. The host makes
// retrieval mandatory for these prompts, while MIRA remains responsible for
// turning the current turn and its conversation context into the actual query.
// This avoids both ungrounded answers and literal searches for follow-ups such
// as "what does it do?".
const FACTUAL_INTENT_SIGNALS = [
  /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell\s+me|let\s+me\s+know|explain|find\s+out)\s+(?:what|who|when|where|which|how|whether)\b/i,
  /^\s*(?:okay|ok|alright|right)?[,!.\s]*(?:what|who|when|where|which)\s+(?:is|are|was|were|does|do|did|has|have|caused|created|founded|owns?|makes?|means?)\b/i,
  /\bwhat\s+[^?!.]{1,120}\s+(?:is|are|was|were|means?)\s*\??\s*$/i,
  /^\s*(?:okay|ok|alright|right)?[,!.\s]*(?:how\s+(?:does|do|did|is|are|was|were|many|much|long|old|big|small|far)|why\s+(?:does|do|did|is|are|was|were))\b/i,
  /^\s*(?:tell\s+me\s+(?:something|more|anything|everything|a\s+bit|a\s+little)?\s*about|explain|define|describe|give\s+me\s+(?:an?\s+)?(?:overview|background|history)\s+of)\b/i,
  /^\s*(?:is|are|was|were|did|does|do|has|have)\s+[^?!.]{2,180}\?\s*$/i,
  /\b(?:fact[-\s]?check|verify|validate|confirm|is\s+it\s+true)\b/i,
];

const NON_FACTUAL_TASK_SIGNALS = [
  /^\s*(?:write|draft|compose|rewrite|rephrase|proofread|summarize|summarise|translate)\b/i,
  /^\s*(?:generate|create|draw|paint|design|make)\b.*\b(?:image|picture|photo|illustration|logo|poem|story|song|script)\b/i,
  /^\s*(?:calculate|compute|solve|simplify|differentiate|integrate)\b/i,
  /\b(?:implement|debug|fix|refactor|write|build|create)\b.*\b(?:code|function|class|component|api|website|app|test|bug)\b/i,
];

export function isFactBasedQuestion(text = '') {
  const value = String(text || '').trim();
  if (!value || isAssistantIdentityQuestion(value) || isImageCapabilityQuestion(value)) return false;
  if (NON_FACTUAL_TASK_SIGNALS.some((rx) => rx.test(value))) return false;
  return FACTUAL_INTENT_SIGNALS.some((rx) => rx.test(value));
}

// Words that name broad / well-known topics. These remain useful for scoring
// bare topic fragments; explicit fact-based questions are validated regardless
// of whether their subject is common.
const COMMON_TOPIC_TOKENS = new Set([
  'love','life','death','time','money','happiness','sadness','luck','fate',
  'food','water','air','fire','earth','sky','sun','moon','star','stars',
  'gravity','math','science','physics','chemistry','biology','history','geography',
  'philosophy','psychology','sociology','economy','politics','art','music','sport',
  'sports','game','games','book','books','movie','movies','show','shows','dream',
  'dreams','people','person','world','animal','animals','plant','plants','color',
  'colors','colour','colours','god','religion','culture','society','nature','technology',
  'computer','phone','car','cars','dog','dogs','cat','cats','bird','birds','tree','trees',
  'flower','flowers','river','ocean','mountain','language','english','programming',
]);

const STRUCTURAL_STOPWORDS = new Set([
  'the','a','an','and','or','but','if','then','than','that','this','these','those',
  'so','to','of','for','from','with','about','around','into','onto','over','under',
  'is','are','was','were','be','been','being','am','do','does','did','done',
  'have','has','had','having','can','could','should','would','may','might','will','shall',
  'tell','me','you','your','my','our','his','her','their','its','it','they','them',
  'we','us','i','someone','something','anyone','anything','everyone','everything',
  'know','let','say','said','please','kindly','maybe','perhaps','also','too','very',
  'really','still','again','just','only','more','less','some','any','few','many','much',
  'what','who','where','when','why','how','which',
]);

// Mirrors the retrieval-routing approach used by Perplexity / GPT-with-browse:
// combine intent with a topic-specificity score. Search only fires when the
// user shows informational intent AND the topic looks specific enough that a
// general LLM is unlikely to know it reliably (proper nouns, slugs, model
// names, niche compound words, quoted entities, etc.).
function scoreTopicSpecificity(text = '') {
  const value = String(text || '');
  if (!value) return { score: 0, hits: [] };

  let score = 0;
  const hits = [];

  if (/["'“”‘’][^"'“”‘’]{2,80}["'“”‘’]/.test(value)) { score += 3; hits.push('quoted'); }
  if (/\b[a-z][a-z0-9]*[-_][a-z0-9][a-z0-9-_]{1,}\b/i.test(value)) { score += 2; hits.push('slug'); }
  if (/\b[A-Z][a-z]+[A-Z][A-Za-z0-9]+\b/.test(value)) { score += 2; hits.push('camel'); }
  if (/\b[A-Za-z]+[0-9]+[A-Za-z0-9]*\b|\b[A-Za-z]*[0-9]{2,}\b/.test(value)) { score += 2; hits.push('digit'); }
  if (/\b[A-Z]{3,8}\b/.test(value) && !/^[A-Z]{3,8}\b/.test(value.trim())) { score += 2; hits.push('acronym'); }

  const tokens = value.split(/\s+/).map((token) => token.replace(/[^\w-]/g, ''));
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (!/^[A-Z][a-z]{2,}$/.test(token)) continue;
    if (COMMON_TOPIC_TOKENS.has(token.toLowerCase())) continue;
    score += 2;
    hits.push(`proper:${token}`);
    break;
  }

  const lowerLong = (value.toLowerCase().match(/\b[a-z]{7,}\b/g) || [])
    .filter((word) => !COMMON_TOPIC_TOKENS.has(word) && !STRUCTURAL_STOPWORDS.has(word));
  if (lowerLong.length > 0) {
    score += 2;
    hits.push(`compound:${lowerLong[0]}`);
  }

  return { score, hits };
}

// Phrases that strongly suggest the topic is broad/well-known. Avoid
// triggering search on these unless the user also shows research intent.
const EVERGREEN_PROMPT_SIGNALS = [
  /^\s*(define|definition\s+of|meaning\s+of)\b/i,
  /\b(in\s+general|generally\s+speaking|broadly\s+speaking)\b/i,
];

const IMAGE_GROUNDED_SEARCH_SIGNALS = [
  /\b(tell\s+me(?:\s+(?:something|more))?|details?|information|info|background|research|explain|what\s+is|what's|identify|recognize|verify|look\s+up|find\s+out|search|check)\b[^.!?]{0,110}\b(image|photo|picture|device|product|object|item|thing|prototype|machine|system|this|that|it)\b/i,
  /\b(image|photo|picture|device|product|object|item|thing|prototype|machine|system|this|that|it)\b[^.!?]{0,110}\b(tell\s+me(?:\s+(?:something|more))?|details?|information|info|background|research|explain|what\s+is|what's|identify|recognize|verify|look\s+up|find\s+out|search|check)\b/i,
];

function detectSearchNeed(text, hasImages = false) {
  const value = String(text || '').trim();
  if (!value) return false;

  // Questions about MIRA herself are conversation, not factual lookups. This
  // must run before broad cues such as "tell me something about" or "current".
  if (!hasImages && (isAssistantIdentityQuestion(value) || isImageCapabilityQuestion(value))) return false;

  // 1) Time-sensitive or explicit "look this up" cues — always search.
  if (SEARCH_SIGNALS.some((rx) => rx.test(value))) return true;

  // 2) Image-grounded research about an attached photo.
  if (hasImages && IMAGE_GROUNDED_SEARCH_SIGNALS.some((rx) => rx.test(value))) return true;

  // 3) Fact-based questions require external validation. Retrieval is
  // deterministic so the model cannot accidentally skip it; MIRA plans the
  // contextual search query in /api/search-query before evidence is fetched.
  if (isFactBasedQuestion(value)) return true;

  const researchIntent = RESEARCH_INTENT_SIGNALS.some((rx) => rx.test(value));
  const infoIntent = INFO_INTENT_SIGNALS.some((rx) => rx.test(value));
  const specificity = scoreTopicSpecificity(value);
  const words = value.split(/\s+/).filter(Boolean).length;
  const topicTokens = value.toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(/[^a-z0-9-]/g, ''))
    .filter((token) => token && !STRUCTURAL_STOPWORDS.has(token));

  // 4) Bare topic shorthand — a short prompt that is just a topic, optionally
  //    ending in "?". e.g. "Algaetree?", "TensorFlow", or "OpenAI?".
  //    Treat as implicit "tell me about X" and search when the topic is
  //    specific enough that an LLM may not know it.
  if (!researchIntent && !infoIntent && words <= 3 && specificity.score >= 2) {
    return true;
  }

  if (!researchIntent && !infoIntent) return false;

  // 5) Investigative intent ("do some digging on X") almost always triggers
  //    search; we only block trivially short prompts with zero topic surface.
  if (researchIntent) {
    if (specificity.score >= 1) return true;
    if (words >= 4) return true;
    return false;
  }

  // Multi-word factual definitions can be deceptively ambiguous even when
  // each individual word looks ordinary (for example, "algae tree"). Route
  // them through live evidence when at least one meaningful topic token is
  // outside the common evergreen vocabulary.
  if (
    infoIntent
    && topicTokens.length >= 2
    && topicTokens.some((token) => !COMMON_TOPIC_TOKENS.has(token))
  ) {
    return true;
  }

  // 6) Non-question informational intent → search when the topic looks
  //    specific enough that a general model may not know it reliably.
  const evergreen = EVERGREEN_PROMPT_SIGNALS.some((rx) => rx.test(value));
  if (evergreen && specificity.score < 3) return false;
  return specificity.score >= 2;
}

const CODE_INTENT_SIGNALS = [
  /\b(?:create|make|design)\b[^.!?]*?\b(?:app|plugin|extension)\b/i,
  /\b(code|coding|source\s*code|implementation|implement|build|develop|program|script|component|page|website|webpage|web\s*app|landing\s*page|template)\b/i,
  /\b(html|css|javascript|js|typescript|ts|jsx|tsx|react|vue|angular|svelte|next\.?js|tailwind|bootstrap|node|python|java|php|ruby|swift|kotlin|sql)\b/i,
  /\b(production[-\s]*ready|end[-\s]*to[-\s]*end|full\s*(?:code|implementation)|complete\s*(?:code|app|website|page))\b/i,
  /\b(navbar|footer|hero|section|layout|responsive|button|form|modal|canvas|dom|api|frontend|backend)\b/i,
];

function detectCodeIntent(text = '') {
  return CODE_INTENT_SIGNALS.some(rx => rx.test(text));
}

// Normalize only routing cues. The original brief (including quoted copy and
// product names) is always passed through to the media service unchanged.
function mediaRequestText(text) {
  return String(text || '').trim().toLowerCase().replace(/’/g, "'")
    .replace(/\b(?:imge|iamge|imgae|immage|imgage|imag|img)s?\b/g, 'image')
    .replace(/\b(?:genrate|genarate)\b/g, 'generate')
    .replace(/\bcreat\b/g, 'create')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:hey|hi)[, ]+)?mira\b[,!:\s]*|^(?:hey|hi)[, ]+/i, '')
    .replace(/[.!?\s]+$/, '');
}

export function isImageCapabilityQuestion(text = '') {
  const value = mediaRequestText(text);
  return /^(?:can you|are you able to|do you) (?:generate|create|make|draw|edit) (?:an? )?(?:images?|pictures?|photos?|illustrations?)(?: here| in this chat)?$/.test(value)
    || /^(?:do you|does mira|does this chat) support (?:image|picture|photo) (?:generation|creation|editing)(?: here| in this chat)?$/.test(value);
}

const IMAGE_ASSET = /\b(?:images?|pictures?|photos?|photographs?|illustrations?|art(?:work)?|logos?|icons?|posters?|wallpapers?|banners?|visuals?|graphics?|infographics?|flyers?|fliers?|portraits?|thumbnails?|stickers?|mascots?|album covers?|product shots?|packshots?|sketch(?:es)?|drawings?|paintings?)\b/g;
const VIDEO_ASSET = /\b(?:videos?|clips?|movies?|animations?|trailers?|reels?)\b|\bshorts?\b(?=\s*(?:[,.!?;:]|$))/g;
const TEXT_OUTPUT = /\b(?:prompts?|captions?|copy|hashtags?|taglines?|slogans?|descriptions?|instructions?|ideas?|guides?|scripts?|briefs?|articles?|reports?|documents?|pdfs?|slides?|presentations?|essays?|stories|story|poems?|texts?)\b/g;
const SOFTWARE_OUTPUT = /\b(?:code|components?|websites?|webpages?|pages?|apps?|generators?|editors?|galleries|gallery|sliders?|grids?|sections?|carousels?|functions?|apis?|snippets?|html|css|jsx|tsx)\b/;
const IMPLEMENTATION_LANGUAGE = /\b(?:in|using|with) (?:plain |vanilla )?(?:html|css|javascript|typescript|python|react|vue|angular|svelte|tailwind)\b/;
const CREATE_ACTION = /^(generate|create|make|design|produce|draw|paint|illustrate|sketch|render|animate|turn|transform|convert|edit|modify|retouch|enhance|upscale|change|replace|remove|add)\b\s*/;

function mediaRequestParts(text) {
  const value = mediaRequestText(text);
  const request = value
    // A personal background sentence may precede the actual instruction.
    // Quoted examples and questions stay under their original governing verb.
    .replace(/^(?:i am|i'm|i have|i've|we are|we're|we have|we've|my|our)\b[^.!?"“”‘’]*[.!?]\s+/, '')
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/^(?:for|based on|using|with)\b[^.!?]*?(?:[,;:]\s*|\s+(?=(?:please|can you|could you|would you)\b))/, '')
    .replace(/^(?:(?:please|kindly)\s+)?(?:(?:can|could|would|will) (?:you|u)\s+)?(?:please\s+|kindly\s+)?/, '')
    .replace(/^(?:help me|i (?:need|want|would like) you to|i(?:'d| would) (?:like|love) (?:for )?you to) /, '');
  const action = request.match(CREATE_ACTION)?.[1] || '';
  const requestedObject = /^(?:i (?:need|want|would like)|i'd like) (?!to\b)/;
  let subject = request.replace(CREATE_ACTION, '').replace(requestedObject, '').replace(/^(?:for )?me\s+/, '');
  if (['turn', 'convert', 'transform'].includes(action)) {
    subject = subject.match(/\b(?:into|to)\s+(.+)/)?.[1] || '';
  }
  // In "a video thumbnail for an Instagram reel", the deliverable is the
  // thumbnail. Source material, destination and styling follow the object.
  const output = subject.split(/[.!?;](?:\s|$)|:\s|,\s*(?:add|include|keep|use|no|without)\b|\s+(?:of|for|from|with|using|to|about|featuring|showing|depicting|based on)\s+/, 1)[0];
  return { request, action, subject, output, wantsObject: requestedObject.test(request) };
}

function isOtherMediaTask({ request, subject, output }) {
  if (/^(?:how|why|what|which|when|where|who|can|could|should|do|does|did|are|is|explain|describe|analy[sz]e|teach|tell|write|draft|compose|brainstorm|suggest|translate|summari[sz]e|find|fetch|get|give|share|search|browse|look up|show|don't|never)\b/.test(request)) return true;
  if (/\bbut (?:what|which|how|where|why|should|can|could)\b/.test(request)) return true;
  if (/\bhow (?:to|can|do|should|would)\b/.test(output) || IMPLEMENTATION_LANGUAGE.test(subject)) return true;
  // In a compound like "story graphic" the requested output is a graphic.
  // In "image prompt" the prompt is the requested output.
  const asksForText = [...output.matchAll(TEXT_OUTPUT)].some(match =>
    output.slice(match.index + match[0].length).trimStart().search(IMAGE_ASSET) !== 0);
  return asksForText || SOFTWARE_OUTPUT.test(output);
}

// Also used before allowing a prior image to turn a contextual follow-up
// into an edit. A caption or how-to question remains a text request there.
export function isNonGenerationMediaRequest(text = '') {
  return isImageCapabilityQuestion(text) || isOtherMediaTask(mediaRequestParts(text));
}

// The attachment supplies the artwork. The object following "onto"/"to" names
// the separate base image, even when the user never says the word "image".
export function attachedArtworkTarget(text = '') {
  const normalized = mediaRequestText(text).replace(/^(?:(?:now|then|also|next)[, ]+)+/, '')
    .replace(/\\(?=[\p{L}])/gu, '').replace(/\blable\b/g, 'label');
  const parts = mediaRequestParts(normalized);
  if (isOtherMediaTask(parts)) return '';
  const match = /^(?:add|apply|place|put|paste|stick|attach|overlay|wrap|use)\s+(?:(?:this|that|the|my|our|supplied|attached|uploaded|brand|product)\s+)+(?:label|logo|sticker|decal|artwork|graphic|design)\s+(?:to|on(?:to)?|over|around)\s+(.+)/.exec(parts.request);
  if (!match || SOFTWARE_OUTPUT.test(match[1]) || /\b(?:video|reel|clip|animation|document|pdf|slide|presentation|email|spreadsheet|form|button|field|folder|file|code|template)\b/.test(match[1])) return '';
  return match[1].split(/[,;.!?]|\s+(?:please|and|with|while|keeping|from|in the (?:last|previous|earlier))\b/, 1)[0].trim();
}

function requestedMediaIntent(text) {
  const parts = mediaRequestParts(text);
  const { action, request, subject, output, wantsObject } = parts;
  if (!subject || isImageCapabilityQuestion(text) || isOtherMediaTask(parts)) return '';

  const image = [...output.matchAll(IMAGE_ASSET)].at(-1);
  const video = [...output.matchAll(VIDEO_ASSET)].at(-1);
  // Keep shorthand such as "an illustration of a fox", but don't treat an
  // incidental photo mentioned in a conversation as permission to generate.
  if (!action && !wantsObject && !/^(?:(?:an?|the) )?(?:image|picture|photo|illustration|artwork|poster|logo|wallpaper|banner|thumbnail|video|clip|movie|animation|reel|trailer) (?:of|with|showing|depicting|about)\b/.test(request)) return '';
  if (action === 'animate') return 'video';
  if (image || video) return video && (!image || video.index > image.index) ? 'video' : 'image';
  if (action && /\bcinematic\b/.test(output)) return 'video';
  if (/^(?:draw|paint|sketch|illustrate|render)$/.test(action) && !detectCodeIntent(subject)) return 'image';
  if (action && /\bposts?\s*$/.test(output)) {
    const includedVisual = /\b(?:with|featuring|including) (?:an? |the |my |our )?(?:image|illustration|graphic|photo|picture)\b/.test(subject);
    if (includedVisual || action === 'design' && /\b(?:instagram|social media|social) posts?\b/.test(output)) return 'image';
  }
  if (/^(?:generate|create|make|design)$/.test(action) && /\b(?:scene|character|concept art)\b/.test(output)) return 'image';
  if (/^(?:edit|modify|retouch|enhance|upscale|change|replace|remove|add)$/.test(action)
    && /\b(?:image|picture|photo|background|logo)\b/.test(subject) && !detectCodeIntent(subject)) return 'image';
  return '';
}

function classifyQuery(text) {
  const mediaIntent = requestedMediaIntent(text);
  if (mediaIntent) return { intent: mediaIntent, complexity: 'low' };

  if (detectCodeIntent(text)) {
    const complexity = /\b(production[-\s]*ready|end[-\s]*to[-\s]*end|complete|full|app|website|architecture)\b/i.test(text) ? 'high' : 'medium';
    return { intent: 'code', complexity };
  }

  let dominated = 'general';
  let maxHits = 0;
  let complexityScore = 0;

  for (const [category, patterns] of Object.entries(COMPLEXITY_SIGNALS)) {
    let hits = 0;
    for (const rx of patterns) {
      if (rx.test(text)) hits++;
    }
    if (hits > maxHits) { maxHits = hits; dominated = category; }
    if (category === 'high') complexityScore += hits * 2;
    else complexityScore += hits;
  }

  // Token-length heuristic
  const wordCount = text.split(/\s+/).length;
  if (wordCount > 150) complexityScore += 2;
  else if (wordCount > 60) complexityScore += 1;

  const complexity = complexityScore >= 4 ? 'high' : complexityScore >= 2 ? 'medium' : 'low';
  return { intent: dominated, complexity };
}

export function isImageGenerationRequest(text = '') {
  const classification = classifyQuery(text);
  return classification.intent === 'image';
}

export function interpretUserPrompt(text = '', hasImages = false) {
  const artworkTarget = hasImages ? attachedArtworkTarget(text) : '';
  const classification = artworkTarget ? { intent: 'image', complexity: 'low' } : classifyQuery(text);
  const codeIntent = classification.intent === 'code' && detectCodeIntent(text);
  const imageIntent = classification.intent === 'image';
  const videoIntent = classification.intent === 'video';
  return {
    intent: classification.intent,
    classification,
    codeIntent,
    imageIntent,
    videoIntent,
    hasImages,
    ...(artworkTarget ? { artworkTarget } : {}),
    route: codeIntent ? 'code' : videoIntent ? 'video' : imageIntent ? 'image' : 'chat',
  };
}

function looksMultilingual(text = '') {
  const value = String(text || '');
  if (!value.trim()) return false;

  // Non-latin scripts are a strong multilingual signal.
  if (/[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(value)) {
    return true;
  }

  // Common language hints for latin-script requests.
  return /\b(in\s+(spanish|hindi|french|german|italian|portuguese|japanese|korean|arabic)|translate|traduce|traducir|traduire|uebersetze|übersetze|bahasa|espanol|español|francais|français|deutsch|portugues|português)\b/i.test(value);
}

// ── Small-talk gating (kept for intent heuristics/search behavior) ─────────
const SMALL_TALK_RE = /^[^\w]*(?:hi+|hii+|hello+|hey+|heya+|yo+|sup+|howdy+|hola|namaste|salaam|salam|ciao|aloha|good\s+(?:morning|afternoon|evening|night|day)|gm|gn|how\s+(?:are|r|do|is|have)\s+(?:you|u|ya|yu|things|it|life|your\s+day|you\s+doing|you\s+been)|how'?s\s+(?:it\s+going|life|your\s+day|things|everything|tricks)|what'?s\s+(?:up|new|good|happening|cracking|cookin'?g?|poppin'?g?)|wassup|wazzup|wyd|nice\s+(?:to\s+meet\s+you|one)|pleasure\s+to\s+meet\s+you|thanks+|thank\s+you|thx+|tysm|ty\b|appreciate\s+it|cool|nice|awesome|great|amazing|wonderful|ok(?:ay)?|alright|sure|sounds\s+good|lol+|haha+|hehe+|lmao+|lmfao+|rofl+|nope+|yep+|yup+|yeah+|yes|no\b|maybe|bye+|goodbye+|see\s+(?:you|ya)|cya|ttyl|peace|catch\s+you\s+later|take\s+care|have\s+a\s+(?:good|nice|great)\s+(?:day|night|one|weekend)|cheer\s+me\s+up|make\s+me\s+(?:laugh|smile|happy)|tell\s+me\s+a\s+joke|joke\s+(?:please|for\s+me)|got\s+any\s+jokes|i'?m\s+(?:sad|bored|happy|tired|fine|good|ok|okay|down|lonely|stressed|excited|chill|chilling)|feeling\s+(?:sad|bored|happy|tired|fine|good|down|low|lonely|stressed|excited)|who\s+are\s+you|what(?:'s|\s+is)\s+your\s+name|your\s+name\??|introduce\s+yourself|tell\s+me\s+about\s+yourself)\b/iu;

function wordCount(text = '') {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

function isTrivialSmallTalk(text = '', { hasImages = false } = {}) {
  if (hasImages) return false;
  const value = String(text || '').trim();
  if (!value) return true;            // empty prompt is harmless
  if (value.length > 140) return false;
  if (wordCount(value) > 14) return false;
  if (/```|\$\$|\\[a-z]+\{/.test(value)) return false; // code/math markup
  return SMALL_TALK_RE.test(value);
}

// ── Public API ─────────────────────────────────────────────────
export function processQuery(userText, hasImages = false) {
  const interpretation = interpretUserPrompt(userText, hasImages);
  const classification = interpretation.classification;
  const searchNeeded = detectSearchNeed(userText, hasImages);

  return {
    classification,
    interpretation,
    needsSearch: searchNeeded,
  };
}
