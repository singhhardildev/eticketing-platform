import { isRouteErrorResponse, Link, useRouteError } from 'react-router';

/**
 * Shown when a route cannot render, most often a page chunk that no longer exists because the site was
 * redeployed while this tab was open. Reloading fetches the current version.
 */
export function RouteError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <div className="paper paper-center">
      <div className="login-card" role="alert">
        <p className="mono-label mono-gold">{notFound ? '404' : 'SOMETHING WENT WRONG'}</p>
        <h1 className="title">{notFound ? 'Page not found' : 'This page could not load'}</h1>
        <p className="muted">
          {notFound
            ? 'The address may be mistyped, or the page has moved.'
            : 'The site may have been updated while this tab was open. Reload to get the latest version.'}
        </p>
        <button type="button" className="btn btn-ink btn-block" onClick={() => window.location.reload()}>
          Reload
        </button>
        <Link to="/">Back to tickets</Link>
      </div>
    </div>
  );
}
