// This provider only reads introductory text from the public MediaWiki API.
// Treat disambiguation and missing extracts as an empty result.
export async function encyclopediaDefinitions(subject, intent, signal) {
  const endpoint = new URL('https://en.wikipedia.org/w/api.php');
  const field = intent.qualifier.split(' ').find(Boolean) || '';
  endpoint.search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2',
    generator: 'search', gsrsearch: [subject, field].filter(Boolean).join(' '), gsrlimit: '6',
    prop: 'extracts|info|pageprops', inprop: 'url', ppprop: 'disambiguation',
    exintro: '1', explaintext: '1', exsentences: '5', exlimit: '6',
  }).toString();
  const deadline = AbortSignal.timeout(3000);
  try {
    const response = await fetch(endpoint, {
      headers: { 'User-Agent': 'MIRA-Research/1.0 (https://www.itsmira.cloud)' },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.query?.pages || []).filter(page => page.extract && !('disambiguation' in (page.pageprops || {}))
      && /^https:\/\/en\.wikipedia\.org\/wiki\//.test(page.fullurl)).map(page => ({
      title: page.title, url: page.fullurl, snippet: page.extract.slice(0, 1400),
    }));
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
