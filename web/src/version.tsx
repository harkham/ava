// The number of the last release and the exact revision can differ between two versions.
import { t } from './language';
declare const __VERSION__: string;
declare const __COMMIT__: string;

/** Where the documentation is read. The page and its section go through t(): the installation guide is translated. */
export const DOCS = 'https://github.com/harkham/ava/blob/main/docs/';
export const HOW_TO_UPDATE = DOCS + t('installation.md#updating');

export function BuildInfo({ update }: { update?: { version: string; url: string } | null }) {
  const label = __VERSION__ === '0.0.0' ? t('Development') : 'v' + __VERSION__;
  return (
    <span className="build-info">
      {label}
      {__COMMIT__ && <> · <a href={'https://github.com/harkham/ava/commit/' + __COMMIT__} target="_blank" rel="noreferrer">{__COMMIT__.slice(0, 7)}</a></>}
      {update && (
        <a className="build-update" href={update.url} target="_blank" rel="noreferrer">
          {t('{version} is available', { version: update.version })}
        </a>
      )}
    </span>
  );
}
