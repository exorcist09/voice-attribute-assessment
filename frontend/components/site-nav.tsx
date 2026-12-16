'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const NAV_ITEMS = [
  { href: '/', label: 'Clip analysis' },
  { href: '/live/', label: 'Live stream' },
  { href: '/evaluation/', label: 'Evaluation' },
];

function isRouteActive(pathname: string, href: string): boolean {
  if (href === '/') {
    return pathname === '/' || pathname === '';
  }
  const normalizedPath = pathname.endsWith('/') ? pathname : `${pathname}/`;
  return normalizedPath === href;
}

export function SiteNav() {
  const pathname = usePathname() || '/';

  return (
    <nav className="site-nav" aria-label="Primary">
      <ul className="nav-list">
        {NAV_ITEMS.map((item) => {
          const active = isRouteActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                className={active ? 'nav-link nav-link-active' : 'nav-link'}
                aria-current={active ? 'page' : undefined}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
