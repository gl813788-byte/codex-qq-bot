// LLBot's stock get_login_info actively refreshes a nickname, and can return
// an old account while offline. Only fall back when the extension is absent.
function readData(result) {
  if (!result.ok || Number(result.body?.retcode ?? 0) !== 0) {
    throw new Error(`OneBot HTTP ${result.status ?? "?"}, retcode ${result.body?.retcode ?? "?"}`);
  }
  const data = result.body?.data;
  if (data?.online === false || data?.good === false) throw new Error("QQ offline");
  return data;
}

async function probe(platform, signal) {
  const call = (operation) => platform.call(operation, {}, { signal });
  let result = await call("getLoginStatus");
  if (result.backend === "llbot" && result.unsupported && (result.status === 404 || result.status === 200)) {
    const status = readData(await call("getStatus"));
    if (status?.online !== true) throw new Error("No QQ online status");
    result = await call("getLoginInfo");
  }
  const data = readData(result);
  if (result.backend === "llbot" && result.operation === "getLoginStatus" && data?.online !== true) {
    throw new Error("No QQ online status");
  }
  const id = data?.user_id;
  if (!(typeof id === "string" || Number.isSafeInteger(id)) || !/^[1-9]\d{0,15}$/.test(id)) {
    throw new Error("No valid OneBot login ID");
  }
  return { selfId: String(id), nickname: typeof data.nickname === "string" ? data.nickname.trim() || null : null };
}

function networkCode(error) {
  return error.cause?.code || error.code;
}

function isTransientProbeError(error) {
  return error.name === "TimeoutError" || ["ETIMEDOUT", "ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(networkCode(error));
}

export function isStartingError(error) {
  return networkCode(error) === "ECONNREFUSED" || isTransientProbeError(error);
}

// Only this read-only probe retries dropped keep-alive connections or a
// timeout. Never retry an explicit negative reply, auth failure or write.
export async function probeQqLogin(platform) {
  try {
    return await probe(platform, AbortSignal.timeout(2500));
  } catch (error) {
    if (!isTransientProbeError(error)) throw error;
    return probe(platform, AbortSignal.timeout(1200));
  }
}
