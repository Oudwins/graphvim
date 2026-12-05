{
  description = "graphvim: keyboard-driven PR review tool";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { self, nixpkgs }:
    let
      # nixpkgs 26.11 dropped x86_64-darwin.
      systems = [
        "aarch64-darwin"
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      version = "0-unstable-${self.lastModifiedDate or "19700101"}-${
        self.shortRev or self.dirtyShortRev or "dirty"
      }";
    in
    {
      packages = forAllSystems (pkgs: rec {
        graphvim = pkgs.callPackage ./nix/package.nix { inherit version; };
        default = graphvim;
      });

      # Building the package runs the Go tests (its checkPhase).
      checks = forAllSystems (pkgs: {
        graphvim = self.packages.${pkgs.stdenv.hostPlatform.system}.graphvim;
      });

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = pkgs.lib.getExe self.packages.${pkgs.stdenv.hostPlatform.system}.graphvim;
        };
      });

      homeManagerModules.default = import ./nix/module.nix { inherit (self) packages; };

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            go
            gopls
            nodejs
            pnpm
            git
            gh
          ];
        };
      });
    };
}
