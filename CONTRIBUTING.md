# Contributing to rhenus

rhenus is in early development. The [requirements](notes/requirements.md) and
[decisions](notes/decisions.md) describe what the library must do and why. Open an issue
before starting a large change, so the design can be discussed first.

The package is marked `private` until its first release, so the release workflow does not
publish it yet.

## Requirements

- Node.js: a version in the `engines.node` range of the root [package.json](package.json).
  [.node-version](.node-version) selects the default.
- pnpm: the version in the `packageManager` field of the root package.json. On Windows, an
  older global pnpm may fail to switch to it automatically. Install that version, or run it
  with `npx pnpm@<version>`.

## Checks

```sh
pnpm install
pnpm run check
```

`pnpm run check` runs the format check, lint, typecheck, build, tests, and type benchmarks. Run it before you
push. `pnpm run format` rewrites files to fix formatting. The `scripts` field of the root
[package.json](package.json) lists the individual checks.

Changes to the core or its types may also need these, from `packages/rhenus`:

| Command                | Use it to                                                         |
| ---------------------- | ----------------------------------------------------------------- |
| `pnpm run bench`       | Time common paths. Compare two runs on the same machine.          |
| `pnpm run bench:types` | Check type costs. Add `-u` to record new ones.                    |
| `pnpm run test:gaps`   | Find faults in the core that `bus.oracle.test.ts` does not catch. |
| `pnpm run test:model`  | Check every order of a few actions on the dispatcher.             |

CI runs the same scripts on Ubuntu and Windows, and builds and tests on the minimum and
newest supported Node.js lines.

## Changesets

Add a changeset for every change that affects package consumers:

```sh
pnpm run changeset
```

Changes that only touch tooling, tests, or notes do not need one.

To release, a maintainer runs `pnpm run version` in a pull request. The release workflow
builds, tests, and packs every pull request as a publish dry run. After the merge, it
publishes each package version that npm does not have yet, and creates its release tag and
GitHub release.

## Pull requests

- Keep each pull request focused, and fill in the template.
- Keep repository content public-safe. Do not commit credentials, private conversation or
  session links, absolute machine paths, or personal contact details. Use an author email
  you are willing to publish, such as your GitHub noreply address.

## Security issues

Do not report vulnerabilities in public issues. Follow the [security policy](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
