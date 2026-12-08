// KYAU's faculties, departments and programs, for the "Generate from KYAU" option.
//
// Source: the faculty and program lists in the English Wikipedia article on Khwaja Yunus Ali
// University (revision of 7 July 2026; kyau.edu.bd itself couldn't be read automatically).
// The article lists programs under faculties but no departments: the department names and all
// codes below are inferred from the program names. Check them against the university's
// official list; a Super Admin can rename anything after generating.

export type PresetDepartment = { code: string; name: string; programs: string[] };
export type PresetFaculty = { code: string; name: string; departments: PresetDepartment[] };

export const KYAU_PRESET: PresetFaculty[] = [
  {
    code: "FSE",
    name: "Faculty of Science & Engineering",
    departments: [
      {
        code: "CSE",
        name: "Computer Science & Engineering",
        programs: ["B.Sc. in Computer Science & Engineering"],
      },
      {
        code: "EEE",
        name: "Electrical & Electronic Engineering",
        programs: ["B.Sc. in Electrical & Electronic Engineering"],
      },
      {
        code: "ETE",
        name: "Electrical & Telecommunication Engineering",
        programs: ["B.Sc. in Electrical & Telecommunication Engineering"],
      },
      {
        code: "ICT",
        name: "Information & Communication Technology",
        programs: ["B.Sc. in Information & Communication Technology"],
      },
      {
        code: "MME",
        name: "Mechatronics & Micro-mechatronics Engineering",
        programs: [
          "B.Sc. in Mechatronics & Micro-mechatronics Engineering",
          "M.Sc. in Mechatronics & Micro-mechatronics Engineering",
        ],
      },
      {
        code: "MP",
        name: "Medical Physics",
        programs: ["M.S. in Medical Physics"],
      },
    ],
  },
  {
    code: "FBS",
    name: "Faculty of Business Studies",
    departments: [
      {
        code: "BBA",
        name: "Business Administration",
        programs: [
          "Bachelor of Business Administration (BBA)",
          "Master of Business Administration (MBA)",
          "Executive Master of Business Administration (EMBA)",
        ],
      },
      {
        code: "MIS",
        name: "Management Information Systems",
        programs: ["Bachelor of Management Information Systems (MIS)"],
      },
    ],
  },
  {
    code: "FBMS",
    name: "Faculty of Bio-medical Science",
    departments: [
      { code: "PHARM", name: "Pharmacy", programs: ["B.Sc. in Pharmacy"] },
      { code: "MB", name: "Microbiology", programs: ["B.Sc. in Microbiology"] },
      {
        code: "BCBT",
        name: "Biochemistry & Biotechnology",
        programs: ["B.Sc. in Biochemistry & Biotechnology"],
      },
    ],
  },
  {
    code: "FHS",
    name: "Faculty of Human Science",
    departments: [
      {
        code: "ENG",
        name: "English",
        programs: ["B.A. (Hons) in English", "M.A. in English (ELT)"],
      },
      {
        code: "IS",
        name: "Islamic Studies",
        programs: [
          "B.A. (Hons) in Islamic Studies",
          "M.A. in Islamic Studies",
          "M.A. in Islamic Studies (Preliminary)",
        ],
      },
      {
        code: "LIS",
        name: "Library & Information Science",
        programs: [
          "Bachelor of Library & Information Science (LIS)",
          "Master of Library & Information Science (M.LIS)",
          "Postgraduate Diploma in Library & Information Science",
        ],
      },
    ],
  },
  {
    code: "FL",
    name: "Faculty of Law",
    departments: [
      {
        code: "LAW",
        name: "Law",
        programs: ["Bachelor of Laws (LLB)", "Master of Laws (LLM)"],
      },
    ],
  },
];
