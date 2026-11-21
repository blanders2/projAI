import { describe, expect, it } from "vitest";
import { serviceUnit } from "../src/service.ts";

describe("serviceUnit", () => {
  it("captures PATH and the ssh agent, quoting for systemd", () => {
    const unit = serviceUnit({
      node: "/home/me/.nvm/versions/node/v22/bin/node",
      hubScript: "/home/me/Projects/projai/apps/hub/dist/hub.js",
      env: { PATH: "/usr/bin:/home/me/My Tools", SSH_AUTH_SOCK: "/run/user/1000/keyring/ssh", HOME: "/home/me", WEIRD: "x", PROJAI_PORT: "50%" },
    });
    expect(unit).toContain('ExecStart="/home/me/.nvm/versions/node/v22/bin/node" "/home/me/Projects/projai/apps/hub/dist/hub.js"');
    expect(unit).toContain('Environment="PATH=/usr/bin:/home/me/My Tools"');
    expect(unit).toContain('Environment="SSH_AUTH_SOCK=/run/user/1000/keyring/ssh"');
    expect(unit).toContain('Environment="PROJAI_PORT=50%%"');
    expect(unit).toContain('Environment="PROJAI_SERVICE=1"');
    expect(unit).not.toContain("WEIRD");
    expect(unit).toContain("WantedBy=default.target");
  });
});
