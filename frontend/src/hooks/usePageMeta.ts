import { useEffect } from 'react';

export const SITE_ORIGIN = 'https://droply.allkvd.dev';

export interface PageMeta {
  title: string;
  description: string;
  /** Route path, e.g. "/about". Leave off for the home page. */
  path?: string;
  /** JSON-LD object describing the page, if any. */
  structuredData?: Record<string, unknown>;
  /** Keep private application routes out of search indexes. */
  noIndex?: boolean;
}

const upsertMeta = (selector: string, attr: 'name' | 'property', key: string, content: string): void => {
  let element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attr, key);
    document.head.appendChild(element);
  }
  element.setAttribute('content', content);
};

/** Keeps document metadata aligned with the active client-side route. */
export function usePageMeta({ title, description, path = '/', structuredData, noIndex = false }: PageMeta): void {
  useEffect(() => {
    const fullTitle = path === '/' ? title : `${title} · Droply`;
    document.title = fullTitle;
    upsertMeta('meta[name="description"]', 'name', 'description', description);
    upsertMeta('meta[property="og:title"]', 'property', 'og:title', fullTitle);
    upsertMeta('meta[property="og:description"]', 'property', 'og:description', description);
    upsertMeta('meta[property="og:url"]', 'property', 'og:url', `${SITE_ORIGIN}${path}`);
    upsertMeta('meta[name="twitter:title"]', 'name', 'twitter:title', fullTitle);
    upsertMeta('meta[name="twitter:description"]', 'name', 'twitter:description', description);
    upsertMeta('meta[name="robots"]', 'name', 'robots', noIndex ? 'noindex,nofollow,noarchive' : 'index,follow');

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = `${SITE_ORIGIN}${path}`;

    const scriptId = 'droply-structured-data';
    document.getElementById(scriptId)?.remove();
    if (structuredData) {
      const script = document.createElement('script');
      script.id = scriptId;
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify(structuredData);
      document.head.appendChild(script);
    }

    return () => document.getElementById(scriptId)?.remove();
  }, [title, description, path, structuredData, noIndex]);
}
