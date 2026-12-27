// The number of the last release and the exact revision can differ between two versions.
import { t } from './language';
declare const __VERSION__: string;
declare const __COMMIT__: string;

export function BuildInfo() {
  const label = __VERSION__ === '0.0.0' ? t('Development') : 'v' + __VERSION__;
  return (
    <span className="build-info">
      {label}
      {__COMMIT__ && <> · <a href={'https://github.com/harkham/ava/commit/' + __COMMIT__} target="_blank" rel="noreferrer">{__COMMIT__.slice(0, 7)}</a></>}
    </span>
  );
}
