# Releasing EverTerm

EverTerm's extension ID is `yairkl.everterm`. Use a Marketplace publisher account that owns `yairkl`, or update the publisher field before packaging if publishing under another identity.

## Development checks

Install Node.js 22 or newer, Python 3, tmux, and Vim. Run `npm ci` to install the pinned tools and activate the Git hooks. The pre-commit hook formats staged files, checks JavaScript and Python syntax, and runs the tmux integration tests. The tests use disposable tmux sockets.

GitHub Actions runs formatting, syntax, integration tests, and VSIX packaging for pull requests and pushes to `master`. To run the same checks locally:

```sh
npm run format:check
npm run check
npm test
npm run package
```

## GitHub release

1. Update the version in `package.json` and `package-lock.json`, and update `CHANGELOG.md`.
2. Integrate the change into `master` and wait for CI to pass.
3. Create an annotated tag that matches the package version, such as `v0.6.0`, and push the tag.
4. GitHub Actions checks that the tag matches the version and points to a commit on `master`. It reruns the checks and publishes the verified VSIX and its SHA-256 checksum to GitHub Releases.

Use the fixtures in `test/remote-ssh/` for a real editor and Remote SSH regression before releases that change connection or debugger behavior.

## Store upload

Open the [Visual Studio Marketplace publisher portal](https://marketplace.visualstudio.com/manage), select the publisher, choose **New extension → Visual Studio Code**, and upload the VSIX from GitHub Releases. Inspect the listing preview and publisher ID before making it visible. [Microsoft's publishing documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) covers account setup and manual upload.

Open VSX uses a separate account, namespace, and [publishing flow](https://github.com/eclipse/openvsx/wiki/Publishing-Extensions). GitHub Releases do not publish to either extension store.

The package includes the upstream MIT notice for the adapted bridge and reserves rights for the original EverTerm work.
