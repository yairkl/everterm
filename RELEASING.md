# Releasing EverTerm

EverTerm's extension ID is `yairkl.everterm`. Use a Marketplace publisher account that owns `yairkl`, or update the publisher field before packaging if publishing under another identity.

## Build and verify

1. Run `node --check extension.js`, `node --check sessions.js`, and the tmux tests in the README.
2. From the project root, run `npx @vscode/vsce@4.1.1 package --no-dependencies`. For reproducible releases, use the same vsce version recorded with the release artifact.
3. Install the VSIX into a temporary editor profile and verify opening a terminal, closing or detaching it, and restoring a surviving session. Use the fixtures in `test/remote-ssh/` for release regression testing.

## Upload

Open the [Visual Studio Marketplace publisher portal](https://marketplace.visualstudio.com/manage), select the publisher, choose **New extension → Visual Studio Code**, and upload the VSIX. Inspect the listing preview and publisher ID before making it visible. [Microsoft's publishing documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) describes account setup and manual upload.

Open VSX publication uses a separate account, namespace and upload flow. Marketplace upload does not list the extension in Open VSX automatically. Review the [Open VSX publishing guide](https://github.com/eclipse/openvsx/wiki/Publishing-Extensions) before distributing there.

The package includes the upstream MIT notice for the adapted bridge and reserves rights for the original EverTerm work.
