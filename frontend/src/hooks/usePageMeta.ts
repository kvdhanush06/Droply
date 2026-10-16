import { useEffect } from 'react';

/** Canonical origin. Kept in one place so the sitemap and manifest agree. */
export const SITE_ORIGIN = 'https://droply.allkvd.dev';

const OG_IMAGE = `${SITE_ORIGIN}/og-image.png`;

export interface PageMeta {
  title: string;
  description: string;
  /** Route path, e.g. "/about". Leave off for the home page. */
  path?: string;
  /** JSON-LD object describing the page, if any. */
  structuredData?: Record<string, unknown>;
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

/**
 * Sets the document title, description, canonical link and social card for
 * the current route.
 *
 * The app is client-rendered, so without this every route - the room page,
 * privacy, the informational pages - ships the same title and description to
 * crawlers and to anything sharing the link. The elements are created if they
 * are missing rather than assumed to be in index.html, because the set of
 * tags differs per page.
 */
export function usePageMeta({ title, description, path = '/', structuredData }: PageMeta): void {
  useEffect(() => {
    const fullTitle = path === '/' ? title : `${title} · Droply`;
    document.title = fullTitle;
    upsertMeta('meta[name="description"]', 'name', 'description', description);
    upsertMeta('meta[property="og:title"]', 'property', 'og:title', fullTitle);
    upsertMeta('meta[property="og:description"]', 'property', 'og:description', description);
    upsertMeta('meta[property="og:url"]', 'property', 'og:url', `${SITE_ORIGIN}${path}`);
    upsertMeta('meta[name="twitter:title"]', 'name', 'twitter:title', fullTitle);
    upsertMeta('meta[name="twitter:description"]', 'name', 'twitter:description', description);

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
  }, [title, description, path, structuredData]);
}

export { OG_IMAGE };