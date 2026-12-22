# Publishing packages

Only for repos that publish to a registry. Tools that ship through GitHub
releases or `cargo install --git` skip this.

## crates.io

1. `Cargo.toml` has description, license, repository, readme, keywords and
   categories. `cargo publish --dry-run` passes.
2. The user creates a token at https://crates.io/settings/tokens and runs
   `gh secret set CARGO_REGISTRY_TOKEN -R <repo>`.
3. When the publish job names an `environment:`, create it with the owner as
   reviewer, so that each publish waits for a click:

   ```sh
   gh api --method PUT repos/<repo>/environments/<environment> --input - \
     <<< "{\"reviewers\":[{\"type\":\"User\",\"id\":$(gh api user --jq .id)}]}"
   ```

   A repo that does not publish has no such environment.

## npm

1. `npm publish --dry-run` lists only files that belong in the package.
2. The user publishes the first version. Visibility and maintainers are set at
   `https://www.npmjs.com/package/<package>/access`.
