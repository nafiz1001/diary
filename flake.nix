{
  description = "Diary: a Progressive Web App that stores encrypted entries in a bucket";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs =
    { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};

      appFiles = pkgs.runCommand "diary-app-files" { } ''
        cp -r ${./app} $out
        chmod -R u+w $out
        # A new version name makes the service worker install the new files. The page footer shows it.
        substituteInPlace $out/index.html $out/service_worker.js --replace-fail __APP_VERSION__ "$(basename $out)"
      '';

      # Files in the Nix store have the modification time 1970. Caddy then sends no Last-Modified
      # header. Other servers send it, and Firefox keeps old app files after an update.
      serveApp = pkgs.writeShellApplication {
        name = "serve-diary-app";
        runtimeInputs = [ pkgs.caddy ];
        text = ''
          echo "Diary: http://localhost:8420/"
          exec caddy file-server --root ${appFiles} --listen 127.0.0.1:8420
        '';
      };

      python = pkgs.python3.withPackages (pythonPackages: [
        pythonPackages.selenium

        # The old app. Remove these after the migration.
        pythonPackages.fastapi
        pythonPackages.httpx
        pythonPackages.jinja2
        pythonPackages.python-multipart
        pythonPackages.sqlmodel
        pythonPackages.uvicorn
      ]);
    in
    {
      packages.${system}.default = appFiles;

      apps.${system}.default = {
        type = "app";
        program = "${serveApp}/bin/serve-diary-app";
        meta.description = "Serve the diary app files on localhost";
      };

      # The Firefox tests are not here, because Firefox does not run reliably in a Nix build.
      checks.${system} = {
        app-files = appFiles;

        unit-tests = pkgs.runCommand "diary-unit-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
          cd ${self}
          node --test 'tests/*.test.mjs'
          touch $out
        '';

        types = pkgs.runCommand "diary-types" { nativeBuildInputs = [ pkgs.typescript ]; } ''
          cd ${self}
          tsc --noEmit -p jsconfig.json
          touch $out
        '';

        # Remove this after the migration.
        migration-script =
          pkgs.runCommand "diary-migration-script" { nativeBuildInputs = [ pkgs.python3 ]; }
            ''
              cd ${self}
              PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover tests
              touch $out
            '';
      };

      # Start Claude Code from this shell. Its sandbox cannot use the Nix daemon, so it can only
      # use tools that are already on PATH.
      devShells.${system}.default = pkgs.mkShell {
        packages = [
          python
          pkgs.firefox
          pkgs.geckodriver
          pkgs.imagemagick
          pkgs.nixd
          pkgs.nixfmt
          pkgs.nodejs
          pkgs.typescript
        ];
      };
    };
}
