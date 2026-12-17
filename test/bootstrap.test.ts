import { createMockHost, type MockHost } from "@plugscape/testing";
import { afterEach, describe, expect, test } from "vitest";
import {
  decryptBootstrapJpeg,
  endpointToBase,
  refreshBootstrap,
} from "../src/bootstrap.ts";
import { config } from "../src/config.ts";
import {
  ADDR_APP_ID,
  ADDR_NODES,
  BOOTSTRAP_SLOT_SECONDS,
  KV_BOOT,
  KV_DID,
} from "../src/consts.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import { resetRuntimeState, runtime } from "../src/session.ts";
import { jsonResponse, makeBootstrapJpeg, TEST_DEVICE_ID } from "./helpers.ts";

let host: MockHost | null = null;

afterEach(() => {
  host?.restore();
  host = null;
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
});

describe("bootstrap.jpg 隐写解密", () => {
  test("当前 slot 解出 masterSecret/signSecret，上一 slot 可回退", async () => {
    host = createMockHost();
    const nowSec = 1_797_413_700;
    const secrets = { masterSecret: "master-new", signSecret: "sign-new" };
    const jpeg = makeBootstrapJpeg(secrets, nowSec);
    await expect(decryptBootstrapJpeg(jpeg, nowSec)).resolves.toEqual(secrets);

    const previous = makeBootstrapJpeg(
      secrets,
      nowSec - BOOTSTRAP_SLOT_SECONDS,
    );
    await expect(decryptBootstrapJpeg(previous, nowSec)).resolves.toEqual(
      secrets,
    );
  });

  test("缺魔数、篡改密文或错误的 slot 返回 null", async () => {
    host = createMockHost();
    const nowSec = 1_797_413_700;
    const jpeg = makeBootstrapJpeg(
      { masterSecret: "master-new", signSecret: "sign-new" },
      nowSec,
    );
    const noMagic = jpeg.slice();
    noMagic[6] = 0;
    await expect(decryptBootstrapJpeg(noMagic, nowSec)).resolves.toBeNull();

    const tampered = jpeg.slice();
    tampered[25] ^= 1;
    await expect(decryptBootstrapJpeg(tampered, nowSec)).resolves.toBeNull();

    await expect(
      decryptBootstrapJpeg(jpeg, nowSec + BOOTSTRAP_SLOT_SECONDS * 3),
    ).resolves.toBeNull();
  });
});

describe("动态寻址端点归一化", () => {
  test("支持字符串与 protocol/host/port 对象形式", () => {
    expect(endpointToBase("https://a.example/")).toBe("https://a.example");
    expect(
      endpointToBase({ protocol: "https", host: "qbfbf.example", port: 443 }),
    ).toBe("https://qbfbf.example");
    expect(
      endpointToBase({ protocol: "http", host: "1.2.3.4", port: 7090 }),
    ).toBe("http://1.2.3.4:7090");
    expect(
      endpointToBase({ protocol: "tcp", host: "x.example", port: 1 }),
    ).toBe("");
    expect(endpointToBase("ftp://a.example")).toBe("");
  });
});

describe("refreshBootstrap", () => {
  test("先走 resolve 节点取 polyvision 对象，再下载并解密 bootstrap", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jpeg = makeBootstrapJpeg(
      { masterSecret: "refreshed-master", signSecret: "refreshed-sign" },
      nowSec,
    );
    host = createMockHost({
      storage: { [KV_DID]: TEST_DEVICE_ID },
      http: (request) => {
        const url = new URL(request.url);
        if (
          url.host === new URL(ADDR_NODES[0]).host &&
          url.pathname === "/api/v1/resolve"
        ) {
          expect(url.searchParams.get("app_id")).toBe(ADDR_APP_ID);
          return jsonResponse({
            code: 0,
            data: {
              endpoints: {
                polyvision: [
                  { protocol: "https", host: "api-one.test", port: 443 },
                  { protocol: "http", host: "api-two.test", port: 7090 },
                ],
              },
            },
          });
        }
        if (
          url.host === "api-one.test" &&
          url.pathname === "/api/v1/app/client/auth/bootstrap.jpg"
        ) {
          return { status: 200, body: jpeg };
        }
        return { status: 404, text: "not found" };
      },
    });

    config.apiBase = "";
    resetRuntimeState();
    await expect(refreshBootstrap()).resolves.toBe(true);
    expect(runtime.masterSecret).toBe("refreshed-master");
    expect(runtime.signSecret).toBe("refreshed-sign");
    expect(runtime.secretsLoaded).toBe(true);
    expect(runtime.hostIndex).toBe(0);
    expect(runtime.hosts).toEqual([
      "https://api-one.test",
      "http://api-two.test:7090",
    ]);
    const bootCache = host.storage.snapshot()[KV_BOOT] as {
      value: { masterSecret: string; signSecret: string };
    };
    expect(bootCache.value).toEqual({
      masterSecret: "refreshed-master",
      signSecret: "refreshed-sign",
    });
    expect(host.http.requests).toHaveLength(2);
    expect(new URL(host.http.requests[0].url).pathname).toBe("/api/v1/resolve");
    expect(new URL(host.http.requests[1].url).host).toBe("api-one.test");
  });

  test("设置 apiBase 时只使用覆盖主机，不再请求 resolve 节点", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jpeg = makeBootstrapJpeg(
      { masterSecret: "custom-master", signSecret: "custom-sign" },
      nowSec,
    );
    host = createMockHost({
      http: (request) => {
        const url = new URL(request.url);
        if (url.host === "custom.test") return { status: 200, body: jpeg };
        return { status: 500, text: "unexpected host" };
      },
    });
    config.apiBase = "http://custom.test";
    await expect(refreshBootstrap()).resolves.toBe(true);
    expect(host.http.requests).toHaveLength(1);
    expect(new URL(host.http.requests[0].url).host).toBe("custom.test");
    expect(runtime.hosts).toEqual(["http://custom.test"]);
    expect(runtime.masterSecret).toBe("custom-master");
  });
});
