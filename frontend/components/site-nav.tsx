'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AudioWaveIcon, ChartBarIcon, RadioIcon } from './icons';

const NAV_ITEMS = [
  { href: '/', label: 'Clip analysis', Icon: AudioWaveIcon },
  { href: '/live/', label: 'Live stream', Icon: RadioIcon },
  { href: '/evaluation/', label: 'Evaluation', Icon: ChartBarIcon },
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
        {NAV_ITEMS.map(({ href, label, Icon }) => {
          const active = isRouteActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                className={active ? 'nav-link nav-link-active' : 'nav-link'}
                aria-current={active ? 'page' : undefined}
              >
                <Icon size={15} />
                <span>{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
