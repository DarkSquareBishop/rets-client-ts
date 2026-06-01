# Contributing

Thanks for your interest in contributing to `@darksquarebishop/rets-client-ts`.

## Development setup

```bash
git clone https://github.com/DarkSquareBishop/rets-client-ts.git
cd rets-client-ts
npm install
npm run verify
```

## Scripts

| Command             | Purpose                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `npm run verify`    | Full check: typecheck, lint, format, build, package checks, tests |
| `npm run test`      | Run vitest                                                        |
| `npm run lint`      | oxlint                                                            |
| `npm run fmt`       | oxfmt (auto-format)                                               |
| `npm run build`     | Build ESM + `.d.ts` to `dist/`                                    |
| `npm run changeset` | Add a changeset for your PR                                       |

## Code style

- TypeScript strict mode, ESM only (`"type": "module"`)
- Format with **oxfmt**, lint with **oxlint**
- Run `npm run verify` before opening a PR

## Changesets

This project uses [Changesets](https://github.com/changesets/changesets) for versioning and releases.

When your PR includes a user-facing change, run:

```bash
npm run changeset
```

Follow the prompts to describe the change and select the semver bump (patch/minor/major). Commit the generated file under `.changeset/`.

## Tests

- Unit and integration tests use **vitest** with **nock** (no real MLS credentials required)
- Tests live in `test/`; fixtures in `test/fixtures/`

### Live MLS smoke tests (optional)

Smoke scripts for Garden State MLS and Brooklyn MLS live in gitignored `tmp/` and require credentials in a gitignored `.env` file. See `tmp/.env.example` for required variables. These are for manual validation only and are not run in CI.

## Pull requests

1. Fork and create a feature branch
2. Add tests for behavior changes
3. Add a changeset if the change is user-facing
4. Ensure `npm run verify` passes
5. Open a PR with a clear description

## Questions

Open a [GitHub issue](https://github.com/DarkSquareBishop/rets-client-ts/issues) for bugs or feature requests.
