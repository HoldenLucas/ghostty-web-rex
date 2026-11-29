{
  lib,
  stdenvNoCC,
  fetchurl,
  # Rex server baked into the page. Left null, the page needs
  # ?server=https://rex-yourhost.ts.net, which is enough for `nix build`.
  serverUrl ? null,
  # Extra @font-face files, for a font that cannot ship here (Comic Code is
  # commercial). Copied over the ones in web/fonts.
  fontsDir ? null,
  # Colours merged over web/theme-default.mjs, in ghostty-web's ITheme keys
  # (background, foreground, cursor, red, brightRed, ...).
  theme ? { },
}:

# The page and libghostty's WASM build, ready to serve as static files.
#
# ghostty-web publishes a single npm package with no dependencies: the WASM
# build, its JS glue, and the renderer. There is nothing to build, so the package
# is unpacked rather than installed with npm.
let
  ghosttyWeb = fetchurl {
    url = "https://registry.npmjs.org/ghostty-web/-/ghostty-web-0.4.0.tgz";
    hash = "sha256-kL9HO2x/Q6teUu6Y2CleBPscawe5KOl5VInfHoy4gC4=";
  };
in
stdenvNoCC.mkDerivation {
  pname = "ghostty-web-rex";
  version = "0.1.0";
  src = ./web;

  dontConfigure = true;
  dontBuild = true;

  # web/client.js imports the glue at the path the page serves it from, and the
  # glue lazy-loads a Vite shim from its own directory, so the whole dist goes
  # along with the WASM.
  installPhase = ''
    runHook preInstall

    mkdir -p $out/vendor
    tar xzf ${ghosttyWeb} -C $out/vendor --strip-components=2 --wildcards 'package/dist/*'
    tar xzf ${ghosttyWeb} -C $out/vendor --strip-components=1 package/ghostty-vt.wasm

    cp -r . $out/

    # Bake the host's Rex server into the page: the client reads it from
    # window.REX_SERVER. A page whose placeholder survived would point at no
    # server, and the browser cannot see that until someone opens it.
    substituteInPlace $out/index.html \
      --replace "@REX_SERVER@" ${lib.escapeShellArg (if serverUrl == null then "" else serverUrl)}
    if grep -q "@REX_SERVER@" $out/index.html; then
      echo "ghostty-web: @REX_SERVER@ left in index.html"
      exit 1
    fi

    # The glue imports this shim by name, so a dist file that is left behind
    # fails in the browser and nowhere else.
    ls $out/vendor/__vite-browser-external-*.js > /dev/null 2>&1 || {
      echo "ghostty-web: the browser shim is missing from dist";
      exit 1;
    }

    runHook postInstall
  ''
  + lib.optionalString (fontsDir != null) ''
    cp ${fontsDir}/*.woff2 $out/fonts/
  ''
  + lib.optionalString (theme != { }) ''
    cat > $out/theme.mjs <<'EOF'
    import { TERMINAL_THEME as DEFAULT_THEME } from './theme-default.mjs';
    export const TERMINAL_THEME = { ...DEFAULT_THEME, ...${builtins.toJSON theme} };
    EOF
  '';

  meta = {
    description = "Ghostty in the browser, backed by a Rex server";
    license = lib.licenses.mit;
    mainProgram = "index.html";
    platforms = lib.platforms.all;
  };
}
