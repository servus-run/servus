import type { DomainConfig, ServiceRedirectRule } from '../shared/types.js';
import { escapeTraefikRuleValue } from '../shared/route-validation.js';
import { httpsRedirectLabels, httpsRouteLabels } from './https-routing.js';

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compileDomainRule(domain: Pick<DomainConfig, 'hostname' | 'pathPrefix'>): string {
  const safeHost = escapeTraefikRuleValue(domain.hostname, 'host');
  if (domain.pathPrefix && domain.pathPrefix !== '/') {
    const safePath = escapeTraefikRuleValue(domain.pathPrefix, 'path');
    return `Host(\`${safeHost}\`) && PathPrefix(\`${safePath}\`)`;
  }
  return `Host(\`${safeHost}\`)`;
}

/**
 * Compile service-wide regex redirect middlewares shared across the service's routers.
 */
export function compileServiceRedirectLabels(
  serviceId: string,
  redirects?: readonly ServiceRedirectRule[],
): { labels: Record<string, string>; middlewareNames: string[] } {
  const labels: Record<string, string> = {};
  const middlewareNames: string[] = [];
  if (!redirects?.length) return { labels, middlewareNames };
  const key = serviceId.replaceAll('-', '');
  redirects.forEach((rule, index) => {
    if (!rule.enabled) return;
    const mw = `${key}-sr-${index}`;
    labels[`traefik.http.middlewares.${mw}.redirectregex.regex`] = rule.regex;
    labels[`traefik.http.middlewares.${mw}.redirectregex.replacement`] = rule.replacement;
    labels[`traefik.http.middlewares.${mw}.redirectregex.permanent`] = String(rule.permanent);
    middlewareNames.push(mw);
  });
  return { labels, middlewareNames };
}

/**
 * Compile deterministic Traefik Swarm labels for one domain route, including
 * optional path-prefix priority, target protocol/path rewrite, strip-prefix,
 * IP allow-list, basic/digest auth, headers, rate limit, compression,
 * body size buffering, redirect target, service redirects, and managed HTTPS routing.
 */
export function compileDomainLabels(
  serviceId: string,
  index: number,
  domain: DomainConfig,
  centralCertificate = false,
  serviceRedirectMiddlewares: readonly string[] = [],
): Record<string, string> {
  const key = serviceId.replaceAll('-', '');
  const route = `${key}-${index}`;
  const hasPath = Boolean(domain.pathPrefix && domain.pathPrefix !== '/');
  const labels: Record<string, string> = {
    'traefik.enable': 'true',
    [`traefik.http.routers.${route}.rule`]: compileDomainRule(domain),
    [`traefik.http.routers.${route}.entrypoints`]: 'web',
    [`traefik.http.routers.${route}.service`]: route,
    [`traefik.http.services.${route}.loadbalancer.server.port`]: String(domain.port),
  };
  if (domain.targetProtocol === 'https') {
    labels[`traefik.http.services.${route}.loadbalancer.server.scheme`] = 'https';
  }
  if (hasPath) {
    labels[`traefik.http.routers.${route}.priority`] = String(1000 + domain.pathPrefix!.length);
  }

  const routeMiddlewares: string[] = [...serviceRedirectMiddlewares];
  if (domain.ipAllowList?.length) {
    const mw = `${route}-ipallow`;
    labels[`traefik.http.middlewares.${mw}.ipallowlist.sourcerange`] = domain.ipAllowList.join(',');
    if (domain.trustedProxies?.depth !== undefined) {
      labels[`traefik.http.middlewares.${mw}.ipallowlist.ipstrategy.depth`] = String(domain.trustedProxies.depth);
    } else if (domain.trustedProxies?.excludedIps?.length) {
      labels[`traefik.http.middlewares.${mw}.ipallowlist.ipstrategy.excludedips`] = domain.trustedProxies.excludedIps.join(',');
    }
    routeMiddlewares.push(mw);
  }
  if (domain.basicAuth?.users.length) {
    const mw = `${route}-basicauth`;
    labels[`traefik.http.middlewares.${mw}.basicauth.users`] = domain.basicAuth.users.join(',');
    routeMiddlewares.push(mw);
  }
  if (domain.digestAuth?.users.length) {
    const mw = `${route}-digestauth`;
    labels[`traefik.http.middlewares.${mw}.digestauth.users`] = domain.digestAuth.users.join(',');
    if (domain.digestAuth.realm) {
      labels[`traefik.http.middlewares.${mw}.digestauth.realm`] = domain.digestAuth.realm;
    }
    routeMiddlewares.push(mw);
  }
  if (domain.rateLimit) {
    const mw = `${route}-ratelimit`;
    labels[`traefik.http.middlewares.${mw}.ratelimit.average`] = String(domain.rateLimit.average);
    labels[`traefik.http.middlewares.${mw}.ratelimit.burst`] = String(domain.rateLimit.burst);
    routeMiddlewares.push(mw);
  }
  if (domain.maxBodyMb !== undefined) {
    const mw = `${route}-buffering`;
    labels[`traefik.http.middlewares.${mw}.buffering.maxRequestBodyBytes`] = String(domain.maxBodyMb * 1024 * 1024);
    routeMiddlewares.push(mw);
  }
  if (domain.compress) {
    const mw = `${route}-compress`;
    labels[`traefik.http.middlewares.${mw}.compress`] = 'true';
    routeMiddlewares.push(mw);
  }
  if (domain.customHeaders && Object.keys(domain.customHeaders).length > 0) {
    const mw = `${route}-headers`;
    for (const [headerName, headerValue] of Object.entries(domain.customHeaders)) {
      labels[`traefik.http.middlewares.${mw}.headers.customResponseHeaders.${headerName}`] = headerValue;
    }
    routeMiddlewares.push(mw);
  }

  const hasTargetPath = Boolean(domain.targetPath && domain.targetPath !== '/');
  if (domain.redirectTarget) {
    const mw = `${route}-redir`;
    const normalized = domain.redirectTarget.replace(/\/+$/, '');
    labels[`traefik.http.middlewares.${mw}.redirectregex.regex`] = '^https?://[^/]+(.*)';
    labels[`traefik.http.middlewares.${mw}.redirectregex.replacement`] = `${normalized}$1`;
    labels[`traefik.http.middlewares.${mw}.redirectregex.permanent`] = String(domain.redirectPermanent ?? true);
    routeMiddlewares.push(mw);
  } else if (hasTargetPath) {
    const normalizedTarget = escapeTraefikRuleValue(domain.targetPath!, 'path').replace(/\/+$/, '');
    if (hasPath) {
      const mw = `${route}-rewrite`;
      const sourcePath = escapeTraefikRuleValue(domain.pathPrefix!, 'path').replace(/\/+$/, '');
      labels[`traefik.http.middlewares.${mw}.replacepathregex.regex`] = `^${escapeRegexLiteral(sourcePath)}(/.*)?$`;
      labels[`traefik.http.middlewares.${mw}.replacepathregex.replacement`] = `${normalizedTarget}$1`;
      routeMiddlewares.push(mw);
    } else {
      const mw = `${route}-addprefix`;
      labels[`traefik.http.middlewares.${mw}.addprefix.prefix`] = normalizedTarget;
      routeMiddlewares.push(mw);
    }
  } else if (domain.stripPrefix && hasPath) {
    const mw = `${route}-strip`;
    labels[`traefik.http.middlewares.${mw}.stripprefix.prefixes`] = domain.pathPrefix!;
    routeMiddlewares.push(mw);
  }

  if (domain.https) {
    Object.assign(
      labels,
      httpsRouteLabels(serviceId, index, domain.hostname, domain.port, centralCertificate, domain.pathPrefix, {
        certResolver: domain.certResolver,
        wildcard: domain.wildcard,
      }),
    );
    if (routeMiddlewares.length) {
      labels[`traefik.http.routers.${route}-https.middlewares`] = routeMiddlewares.join(',');
    }
  }
  if (domain.redirectHttps) {
    Object.assign(labels, httpsRedirectLabels(serviceId, index, domain.hostname, domain.port));
  } else if (routeMiddlewares.length) {
    labels[`traefik.http.routers.${route}.middlewares`] = routeMiddlewares.join(',');
  }
  return labels;
}
