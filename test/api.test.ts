import { createHash } from "node:crypto";
import { createMockHost, type MockHost } from "@plugscape/testing";
import { afterEach, describe, expect, test } from "vitest";
import { apiCall, apiCallRaw } from "../src/api.ts";
import { bytesToUtf8 } from "../src/bytes.ts";
import { config } from "../src/config.ts";
import { APP_ID, KV_DID } from "../src/consts.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import { v3Decrypt } from "../src/magic.ts";
import { resetRuntimeState, runtime } from "../src/session.ts";
import {
  deviceSecretFor,
  jsonResponse,
  makeBootstrapJpeg,
  okData,
  TEST_DEVICE_ID,
  TEST_DEVICE_STORAGE,
} from "./helpers.ts";

let host: MockHost | null = null;

afterEach(() => {
  host?.restore();
  host = null;
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
});

function md5(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}

describe("多主机回退", () => {
  test("默认主机第一个不可用时会尝试下一个并记住成功索引", async () => {
    host = createMockHost({
      storage: TEST_DEVICE_STORAGE,
      http: (request) => {
        const url = new URL(request.url);
        if (url.host === "qbfbf.zshtys888.com") {
          return { status: 503, text: "down" };
        }
        if (
          url.host === "rgxbm.xiaoxiangkj.com" &&
          url.pathname === "/api/v1/app/client/example"
        ) {
          return jsonResponse({
            code: 200,
            success: true,
            data: { from: "second" },
          });
        }
        return jsonResponse({ code: 404 }, 404);
      },
    });
    config.apiBase = "";
    resetRuntimeState();
    const result = await apiCall<{ from: string }>(
      "/api/v1/app/client/example",
      {},
    );
    expect(result).toEqual({ from: "second" });
    expect(
      host.http.requests.map((request) => new URL(request.url).host),
    ).toEqual(["qbfbf.zshtys888.com", "rgxbm.xiaoxiangkj.com"]);
    expect(runtime.hostIndex).toBe(1);
  });
});

describe("403 触发 bootstrap 自愈", () => {
  test("无 data 的 403 会刷新密钥并用新 signSecret 重试同一请求", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const bootstrapJpeg = makeBootstrapJpeg(
      { masterSecret: "new-master", signSecret: "new-sign" },
      nowSec,
    );
    let apiCalls = 0;
    let bootstrapCalls = 0;
    const apiRequests: Array<Record<string, string>> = [];
    host = createMockHost({
      storage: TEST_DEVICE_STORAGE,
      http: (request) => {
        const url = new URL(request.url);
        if (
          url.host === "custom.test" &&
          url.pathname === "/api/v1/app/client/auth/bootstrap.jpg"
        ) {
          bootstrapCalls += 1;
          return { status: 200, body: bootstrapJpeg };
        }
        if (
          url.host === "custom.test" &&
          url.pathname === "/api/v1/app/client/check"
        ) {
          apiCalls += 1;
          apiRequests.push(request.headers);
          if (apiCalls === 1) {
            return jsonResponse({ code: 403, data: null });
          }
          return okData({ ok: true });
        }
        return jsonResponse({ code: 404 }, 404);
      },
    });
    config.apiBase = "http://custom.test";
    resetRuntimeState();
    const result = await apiCallRaw("/api/v1/app/client/check", {
      hello: "refresh",
    });
    expect(result?.code).toBe(200);
    expect(apiCalls).toBe(2);
    expect(bootstrapCalls).toBe(1);
    expect(runtime.masterSecret).toBe("new-master");
    expect(runtime.signSecret).toBe("new-sign");
    expect(host.storage.snapshot()[KV_DID]).toBe(TEST_DEVICE_ID);

    const lastHeaders = apiRequests[1];
    expect(lastHeaders["X-Signature"]).toBe(
      md5(
        `${lastHeaders["X-Timestamp"]}${lastHeaders["X-Nonce"]}${APP_ID}new-sign`,
      ),
    );
    const requests = host.http.requests;
    expect(requests).toHaveLength(3);
    const secondBody = requests[2].body as Uint8Array;
    const decrypted = await v3Decrypt(
      deviceSecretFor(TEST_DEVICE_ID, "new-master"),
      secondBody,
    );
    expect(JSON.parse(bytesToUtf8(decrypted))).toEqual({ hello: "refresh" });
  });
});
