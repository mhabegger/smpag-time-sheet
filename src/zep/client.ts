import axios, { type AxiosInstance } from "axios";
import { getEnv } from "../config/env.js";
import type {
  ZepProject,
  ZepTask,
  ZepActivity,
  ZepAttendance,
  CreateAttendanceInput,
  PaginatedResponse,
} from "./types.js";

/** Max ZEP requests in flight — callers fan out freely, this bounds the burst. */
const MAX_CONCURRENT = 8;

export class ZepClient {
  private http: AxiosInstance;
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor() {
    const env = getEnv();
    this.http = axios.create({
      baseURL: env.ZEP_BASE_URL,
      headers: {
        Authorization: `Bearer ${env.ZEP_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    });
  }

  /** Fetch all projects, optionally filtered by date range */
  async getProjects(startDate?: string, endDate?: string): Promise<ZepProject[]> {
    const params: Record<string, string> = {};
    if (startDate) params.start_date = startDate;
    if (endDate) params.end_date = endDate;
    return this.fetchAllPages<ZepProject>("/projects", params);
  }

  /** Fetch tasks for a specific project */
  async getProjectTasks(projectId: number): Promise<ZepTask[]> {
    return this.fetchAllPages<ZepTask>(`/projects/${projectId}/tasks`);
  }

  /** Fetch activities for a specific project */
  async getProjectActivities(projectId: number): Promise<ZepActivity[]> {
    return this.fetchAllPages<ZepActivity>(`/projects/${projectId}/activities`);
  }

  /** Fetch attendances for a date (optionally filtered by employee) */
  async getAttendances(
    date: string,
    employeeId?: string
  ): Promise<ZepAttendance[]> {
    return this.getAttendancesRange(date, date, employeeId);
  }

  /** Fetch attendances for a date range (optionally filtered by employee) */
  async getAttendancesRange(
    startDate: string,
    endDate: string,
    employeeId?: string
  ): Promise<ZepAttendance[]> {
    const params: Record<string, string> = {
      start_date: startDate,
      end_date: endDate,
    };
    if (employeeId) params.employee_id = employeeId;
    return this.fetchAllPages<ZepAttendance>("/attendances", params);
  }

  /** Create a new attendance entry */
  async createAttendance(
    input: CreateAttendanceInput
  ): Promise<ZepAttendance> {
    const resp = await this.http.post("/attendances", input);
    return resp.data;
  }

  /** Delete an attendance entry */
  async deleteAttendance(id: number): Promise<void> {
    await this.http.delete(`/attendances/${id}`);
  }

  /** Run a request under the concurrency limit. */
  private async limited<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT)
      await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** GET with backoff on 429/503 (parallel fetches can trip rate limits). */
  private async get<T>(url: string, params: Record<string, string | number>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.limited(() => this.http.get<T>(url, { params }))).data;
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        if ((status !== 429 && status !== 503) || attempt >= 4) throw err;
        const retryAfter = Number(
          axios.isAxiosError(err) ? err.response?.headers["retry-after"] : NaN
        );
        const wait = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, Math.min(wait, 10_000)));
      }
    }
  }

  /** Generic paginated fetch: page 1 tells how many pages, the rest run in parallel. */
  private async fetchAllPages<T>(
    url: string,
    params: Record<string, string> = {}
  ): Promise<T[]> {
    const page = (n: number) =>
      this.get<PaginatedResponse<T>>(url, { ...params, limit: 100, page: n });
    const first = await page(1);
    const rest = await Promise.all(
      Array.from({ length: Math.max(0, first.meta.last_page - 1) }, (_, i) => page(i + 2))
    );
    return [first, ...rest].flatMap((r) => r.data);
  }
}
