{
  description = "Ghostty in the browser, backed by a Rex server";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  # Only for `nix run .#bombadil`; the page and its module never touch it.
  inputs.bombadil.url = "github:antithesishq/bombadil/v0.8.0";

  outputs =
    {
      self,
      nixpkgs,
      bombadil,
    }:
    let
      # The only platforms a Rex server runs on. There is nothing to build, so a
      # package for the host that serves it is all anyone needs.
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
    in
    {
      packages = nixpkgs.lib.genAttrs systems (system: {
        default =
          nixpkgs.legacyPackages.${system}.callPackage ./package.nix { };
      });

      nixosModules.default = ./module.nix;

      # The Bombadil spec against a live Rex server; see bombadil/run.sh.
      #   REX_ENDPOINT=https://rex-yourhost.ts.net PAGE_ORIGIN=https://... nix run .#bombadil -- 10m
      apps = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          run = pkgs.writeShellApplication {
            name = "bombadil-run";
            runtimeInputs = [
              bombadil.packages.${system}.default
              pkgs.chromium
              pkgs.nodejs
              pkgs.openssl
              pkgs.python3
            ];
            text = ''
              PAGE_DIR="''${PAGE_DIR:-${self.packages.${system}.default}}" exec ${self}/bombadil/run.sh "$@"
            '';
          };
        in
        {
          bombadil = {
            type = "app";
            program = "${run}/bin/bombadil-run";
          };
        }
      );

      checks = nixpkgs.lib.genAttrs systems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          themed = pkgs.callPackage ./package.nix {
            # Keep in step with THEME_OVERRIDE in checks/theme.mjs.
            theme = {
              background = "#1e1e2e";
              red = "#f38ba8";
            };
          };

          # The test tooling's npm packages, from package-lock.json. The page
          # itself still has none.
          testModules = pkgs.importNpmLock.buildNodeModules {
            npmRoot = ./.;
            inherit (pkgs) nodejs;
          };
        in
        {
          theme = pkgs.runCommand "check-theme" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
            THEME_DIR=${themed} node ${./checks/theme.mjs}
            touch $out
          '';

          # Hegel's property tests. CI makes Hegel derandomize and skip its
          # example database, which a sandbox could not keep anyway.
          hegel = pkgs.runCommand "check-hegel" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
            cp -r ${./.} source
            chmod -R u+w source
            cd source
            ln -s ${testModules}/node_modules node_modules
            CI=1 node --test tests/*.test.mjs
            touch $out
          '';
        }
      );
    };
}
