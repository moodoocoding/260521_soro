import { getFirebaseServices } from "../server/firebase-admin.mjs";
import { schoolAction } from "../server/school-year.mjs";
import { YearError } from "../server/roster.mjs";

function json(status, body) {
  return Response.json(body, { status, headers:{ "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff" } });
}

export async function POST(request) {
  try {
    const origin = request.headers.get("origin");
    if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
      throw new YearError("사이트에서 다시 요청하세요.",403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
      throw new YearError("잘못된 요청 형식입니다.",415);
    }
    const text = await request.text();
    if (Buffer.byteLength(text) > 1024*1024) throw new YearError("명단 파일은 1MB 이내로 저장하세요.",413);
    let body;
    try { body = JSON.parse(text); } catch { throw new YearError("요청 내용을 확인하세요."); }
    if (!["login","signup"].includes(body?.action) && !request.headers.get("authorization")) {
      throw new YearError("관리자로 다시 로그인하세요.",403);
    }
    const result = await schoolAction(getFirebaseServices(), body, request.headers.get("authorization"));
    return json(200, { status:"success", ...result });
  } catch (error) {
    if (error instanceof YearError) return json(error.status, {status:"error",message:error.message});
    console.error("[school-year]",error.code || "unknown");
    return json(503, {status:"error",message:"학년도 처리 결과를 확인하지 못했습니다. 새로고침해 현재 학년도와 가입 상태를 확인하세요."});
  }
}
