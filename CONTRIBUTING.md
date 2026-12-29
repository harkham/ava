# Contributing to Ava

Use Node.js 24 and npm. `npm ci` installs the dependencies and turns on the local check of commit messages.
Run `npm run check` to check types and run the tests, then `npm run test:interface` to build the interface and walk
through it in Chrome with made-up data. Set the `CHROME` variable to use another Chromium binary.

[docs/development.md](docs/development.md) describes the commands and the code layout.

## Language

The project works in English: code, documentation, commits, pull requests, comments and tests. The code was first written
in French, and [a few names](docs/development.md#names-that-stay-in-french) stay in French because they are stored in
databases.

The README and the installation guide also exist in French (`README.fr.md`, `docs/installation.fr.md`): change both
versions together.

The interface is available in English and French, and every text needs both. To write one, or to add a language, see
[docs/languages.md](docs/languages.md).

## Commits and versions

Write messages in English, in the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) format. CI also
checks the title of pull requests, because it can become the merge message.

| Example | After 0.4.2 | After 1.4.2 |
| --- | --- | --- |
| `fix(chat): restore mentions` | 0.4.3 | 1.4.3 |
| `perf: speed up search` | 0.4.3 | 1.4.3 |
| `feat(agents): compare models` | 0.5.0 | 1.5.0 |
| `feat!: change the backup format` | 0.5.0 | 2.0.0 |

A `BREAKING CHANGE:` line at the end of the message also marks a breaking change.
The types `docs`, `test`, `refactor`, `build`, `ci` and `chore` do not trigger a release on their own.

## Releases

1. Every push to `main` runs the CI checks.
2. Once they pass, Release Please opens or updates a pull request that gathers the changes to release.
3. Read the version number and the changelog. Merge that pull request when you want to release.
4. After the checks on `main`, Release Please creates the `vX.Y.Z` tag and the GitHub release.

Versions start at **0.1.0**. The starting point in the configuration leaves out the old Hive commits. The interface reads
the version number from `package.json` at build time and also shows the commit. Release Please maintains the manifest, the
npm files and the changelog. To force a version number in exceptional cases, add a line such as `Release-As: 0.3.0` at the
end of a commit message.

On a new repository, allow GitHub Actions to create pull requests in the general Actions settings.
Each release publishes its Docker image on `ghcr.io/harkham/ava`. Releasing and
[deploying to Kubernetes](deploy/README.md) are independent. To deploy a specific version, use a clean working tree on the
tag you want and run `deploy/deploy.sh`.
