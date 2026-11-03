import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

// This file is imported only by the server function, never by browser code.
export function getFirebaseServices() {
  const appName = "soro-password-reset";
  let app = getApps().find(candidate => candidate.name === appName);
  if (!app) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      const error = new Error("Firebase server credentials are not configured.");
      error.code = "reset/not-configured";
      throw error;
    }
    const credentials = JSON.parse(raw);
    // Keep resets on the same project as firebase-backend.js.
    if (credentials.project_id !== "soro-migration-test") {
      const error = new Error("Firebase server project does not match the site.");
      error.code = "reset/project-mismatch";
      throw error;
    }
    app = initializeApp({
      credential: cert({
        projectId: credentials.project_id,
        clientEmail: credentials.client_email,
        privateKey: credentials.private_key?.replace(/\\n/g, "\n")
      })
    }, appName);
  }
  return { auth: getAuth(app), db: getFirestore(app) };
}
