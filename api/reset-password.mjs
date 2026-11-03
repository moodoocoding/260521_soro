import { getFirebaseServices } from "../server/firebase-admin.mjs";
import { handlePasswordResetRequest } from "../server/reset-password.mjs";

export function POST(request) {
  return handlePasswordResetRequest(request, getFirebaseServices);
}

export function GET(request) {
  return handlePasswordResetRequest(request, getFirebaseServices);
}
