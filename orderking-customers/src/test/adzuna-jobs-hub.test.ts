import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  JOB_CATEGORIES,
  REAL_TIME_JOB_CATALOG,
  filterJobs,
  searchJobs,
  fetchRemotiveJobs,
  type LiveJob,
} from "../lib/career/adzuna-jobs-service";
import { TutorJobsHub } from "../components/tutor-jobs/tutor-jobs-hub";
import { TutorJobsHub as EducationTutorJobsHub } from "../components/education/tutor-jobs-hub";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

const FIXTURE_JOBS: LiveJob[] = [
  {
    id: "fx-1",
    title: "Full Stack Engineer (React)",
    company: "Partner Employer A",
    location: "Remote (Work From Home)",
    city: "Remote",
    category: "Remote / Work From Home",
    salaryRange: "₹12,00,000 / yr",
    workType: "Full-Time",
    description: "Build React TypeScript web apps.",
    skills: ["React", "TypeScript"],
    postedDate: "Today",
    applyUrl: "https://example.com/jobs/1",
    source: "Direct Employer",
  },
  {
    id: "fx-2",
    title: "Operations Coordinator",
    company: "Partner Employer B",
    location: "Guwahati, Assam",
    city: "Guwahati",
    category: "Pan-India National Roles",
    salaryRange: "₹4,80,000 / yr",
    workType: "Full-Time",
    description: "Coordinate regional merchant logistics.",
    skills: ["Operations"],
    postedDate: "Today",
    applyUrl: "https://example.com/jobs/2",
    source: "Direct Employer",
  },
  {
    id: "fx-3",
    title: "Delivery Fleet Partner",
    company: "OrderKing Logistics",
    location: "Karimganj, Assam",
    city: "Karimganj",
    category: "Local City & Fleet Delivery Gigs",
    salaryRange: "₹25,000 / mo",
    workType: "Flexible Gig",
    description: "Last-mile delivery operations.",
    skills: ["Two-Wheeler"],
    postedDate: "Today",
    applyUrl: "/join-fleet",
    source: "Direct Employer",
  },
  {
    id: "fx-4",
    title: "Technical Content Reviewer",
    company: "Partner Employer C",
    location: "Bengaluru, Karnataka",
    city: "Bengaluru",
    category: "Freelance & Digital Tasks",
    salaryRange: "₹1,200 / review",
    workType: "Freelance",
    description: "Review TypeScript problems.",
    skills: ["TypeScript"],
    postedDate: "Today",
    applyUrl: "https://example.com/jobs/4",
    source: "Direct Employer",
  },
];

describe("All-India & Global Jobs Hub (Adzuna & Live Feeds)", () => {
  it("exports both component entrypoints with identical component reference", () => {
    expect(TutorJobsHub).toBeDefined();
    expect(EducationTutorJobsHub).toBe(TutorJobsHub);
  });

  it("supports all 4 required job categories without hardcoded fake catalog rows", () => {
    expect(JOB_CATEGORIES).toEqual([
      "Remote / Work From Home",
      "Pan-India National Roles",
      "Local City & Fleet Delivery Gigs",
      "Freelance & Digital Tasks",
    ]);
    expect(REAL_TIME_JOB_CATALOG).toEqual([]);
  });

  it("filters accurately across categories, titles, skills, and locations", () => {
    const remoteJobs = filterJobs(FIXTURE_JOBS, { category: "Remote / Work From Home" });
    expect(remoteJobs.every((j) => j.category === "Remote / Work From Home")).toBe(true);
    expect(remoteJobs).toHaveLength(1);

    const fleetJobs = filterJobs(FIXTURE_JOBS, { category: "Local City & Fleet Delivery Gigs" });
    expect(fleetJobs.every((j) => j.category === "Local City & Fleet Delivery Gigs")).toBe(true);
    expect(fleetJobs).toHaveLength(1);

    const reactJobs = filterJobs(FIXTURE_JOBS, { query: "React" });
    expect(reactJobs).toHaveLength(1);
    expect(reactJobs[0].id).toBe("fx-1");

    const guwahatiJobs = filterJobs(FIXTURE_JOBS, { location: "Guwahati" });
    expect(guwahatiJobs).toHaveLength(1);

    const bengaluruJobs = filterJobs(FIXTURE_JOBS, { location: "Bengaluru" });
    expect(bengaluruJobs).toHaveLength(1);
  });

  it("purges all marketing slogans and fake application fees from tutor-jobs-hub", () => {
    const hubCode = read("../components/tutor-jobs/tutor-jobs-hub.tsx");

    expect(hubCode).not.toContain("0% deductions");
    expect(hubCode).not.toContain("zero placement fees");
    expect(hubCode).not.toContain("zero registration fee");
    expect(hubCode).not.toContain("Zero Security Deposit Policy");
    expect(hubCode).not.toContain("Zero Security Bond Policy");
    expect(hubCode).not.toContain("Anti-Scam Verified Direct Dispatch");
    expect(hubCode).not.toContain("Zero Bond");

    expect(hubCode).not.toContain("JOB_APPLICATION_PLATFORM_FEE_INR");
    expect(hubCode).not.toContain("Direct Apply (₹29)");
    expect(hubCode).not.toContain("Pay ₹29");

    expect(hubCode).toContain("Remote / Work From Home");
    expect(hubCode).toContain("Pan-India National Roles");
    expect(hubCode).toContain("Local City & Fleet Delivery Gigs");
    expect(hubCode).toContain("Freelance & Digital Tasks");
    expect(hubCode).toContain("job.salaryRange");
    expect(hubCode).toContain("job.location");
    expect(hubCode).toContain("job.company");
    expect(hubCode).toContain("<span>Apply</span>");
    expect(hubCode).toContain("No verified employer is connected");
  });

  it("fails closed to empty array when live providers return nothing offline", async () => {
    const result = await searchJobs({ query: "Full Stack", location: "Remote", preferFeed: "catalog" });
    expect(result.jobs).toEqual([]);
    expect(result.total).toBe(0);
  });

  it("exports fetchRemotiveJobs and queries the free live Remotive API connector", async () => {
    expect(typeof fetchRemotiveJobs).toBe("function");
    const jobs = await fetchRemotiveJobs({ query: "Engineer", limit: 3 });
    expect(Array.isArray(jobs)).toBe(true);
    if (jobs.length > 0) {
      expect(jobs[0].source).toBe("Remotive");
      expect(jobs[0].applyUrl).toBeTruthy();
    }
  }, 15000);
});
