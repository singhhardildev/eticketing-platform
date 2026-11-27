import { Link } from 'react-router';

export function NotFound() {
  return (
    <section className="narrow">
      <p className="mono-label">404</p>
      <h1 className="title">This page is not on the guest list</h1>
      <p className="lede">The address may be mistyped, or the page has moved.</p>
      <Link className="btn btn-accent" to="/">
        Back to tickets
      </Link>
    </section>
  );
}
