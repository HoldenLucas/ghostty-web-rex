# A Ghostty terminal in the browser, with a Rex server as the backend.
#
# The page is static files, so there is no daemon: `tailscale serve` hands out
# the store path as a Tailscale Service. The Rex server separately has to allow
# the page's origin, because a browser stamps it on the WebSocket handshake; see
# `origin` below.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.ghostty-web-rex;
  inherit (lib) mkIf mkOption mkEnableOption types;
in
{
  options.services.ghostty-web-rex = {
    enable = mkEnableOption "the Ghostty web terminal";

    serverUrl = mkOption {
      type = types.str;
      example = "https://rex-myhost.example.ts.net";
      description = ''
        Rex server the page connects to. A page opened with
        `?server=https://...` overrides it, which is how one deployment reaches
        several servers.
      '';
    };

    package = mkOption {
      type = types.package;
      readOnly = true;
      default = pkgs.callPackage ./package.nix {
        serverUrl = cfg.serverUrl;
        fontsDir = cfg.fonts;
        inherit (cfg) theme;
      };
      description = ''
        The static site, for hosts that serve it some other way than a Tailscale
        Service.
      '';
    };

    fonts = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = lib.literalExpression "./ghostty-web-fonts";
      description = ''
        Directory of extra `.woff2` fonts copied over `web/fonts`, for a font
        that cannot ship in the repo (Comic Code is commercial). The page's font
        stack ends in `monospace`, so leaving it null only changes the look.
      '';
    };

    theme = mkOption {
      type = types.attrsOf types.str;
      default = { };
      example = {
        background = "#1e1e2e";
        foreground = "#cdd6f4";
        red = "#f38ba8";
      };
      description = ''
        Colours merged over the default theme (web/theme-default.mjs), in
        ghostty-web's ITheme keys. The tab bar and status dot follow them.
      '';
    };

    origin = mkOption {
      type = types.str;
      readOnly = true;
      default = "https://${cfg.tailscale.serviceName}.${cfg.tailscale.domain}";
      description = ''
        The origin a browser stamps on its WebSocket handshake to the Rex server.
        A page that matches could drive a shell, so the server has to name it:

        ```nix
        services.rex.webSocketOriginPatterns = [ config.services.ghostty-web-rex.origin ];
        ```

        This module does not do that itself: a definition of an option the host
        does not have fails the evaluation, and checking for the Rex module from
        here means reading the whole config it is part of.
      '';
    };

    tailscale = {
      enable = mkEnableOption "serving the page as a Tailscale Service" // {
        default = true;
      };

      serviceName = mkOption {
        type = types.str;
        default = "ghostty-web";
        description = ''
          Service name, so the page lives at https://<serviceName>.<domain>.
          Register it once in the Tailscale admin console with endpoint `tcp:443`,
          the way any other Service is added.
        '';
      };

      domain = mkOption {
        type = types.str;
        default = "";
        example = "example.ts.net";
        description = "The tailnet's MagicDNS domain, the second half of `origin`.";
      };
    };
  };

  config = mkIf cfg.enable {
    # Idempotent and cheap, so re-asserting it every boot is safe and survives a
    # lost serve config.
    systemd.services = mkIf cfg.tailscale.enable {
      tailscale-serve-ghostty-web = {
        description = "Advertise the Ghostty web terminal as a Tailscale Service";
        wantedBy = [ "multi-user.target" ];
        wants = [ "tailscaled.service" ];
        after = [ "tailscaled.service" ];
        serviceConfig = {
          Type = "oneshot";
          # tailscaled may not have its netmap up yet on the first try.
          Restart = "on-failure";
          RestartSec = 5;
          StartLimitBurst = 60;
        };
        script = lib.escapeShellArgs [
          "${pkgs.tailscale}/bin/tailscale"
          "serve"
          "--service=svc:${cfg.tailscale.serviceName}"
          "--https=443"
          cfg.package
        ];
      };
    };
  };
}
