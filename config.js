// Display config for the parts-ageing dashboard.

const CONFIG = {
  // Outlet name -> report branch name. Outlets not listed here are shown
  // with the -SPR / -AW suffix stripped.
  BRANCH_NAMES: {
    "EAST BY PASS ROAD-SPR": "TIRUNELVELI",
    "NEAR HINDU COLLEGE-SPR": "NAGERCOIL",
    "MADURAI-SPR": "SIMMAKAL",
    "DEVIPATTINAM ROAD-SPR": "RAMNAD",
    "VELAYUTHAM ROAD-SPR": "SIVAKASI",
    "BURMA COLONY-SPR": "KARAIKUDI",
    "NEHRU NAGAR MADURAI-SPR": "NEHRU NAGAR",
  },

  // Region grouping for report tables (mirrors the reference report layout).
  // Branches not listed in any region fall into an unlabelled group.
  REGIONS: [
    {
      name: "MADURAI REGION",
      outlets: [
        "THIRUPARANKUNDRAM-SPR", "CUMBUM-SPR", "MADURAI-SPR",
        "NEHRU NAGAR MADURAI-SPR", "CHOKIKULAM-SPR",
        "DEVIPATTINAM ROAD-SPR", "VELAYUTHAM ROAD-SPR", "RAJAPALAYAM-SPR",
        "BURMA COLONY-SPR", "PALANI-SPR", "DINDIGUL-SPR",
      ],
    },
    {
      name: "TIRUNELVELI REGION",
      outlets: [
        "EAST BY PASS ROAD-SPR", "AMBASAMUDRAM-SPR", "MARTHANDAM-SPR",
        "NEAR HINDU COLLEGE-SPR", "TENKASI-SPR", "THOOTHUKUDI-SPR",
        "THUCKALAY-AW",
      ],
    },
  ],

  // Category (input "Category" column) -> report section. Raw categories
  // seen in the file: M, AA, AG, T. Adjust the grouping if needed.
  CATEGORY_GROUPS: [
    { name: "MGP", cats: ["M"] },
    { name: "MGA", cats: ["AA", "AG"] },
    { name: "MGO", cats: ["T"] },
  ],

  // Values are reported in lakhs (rupees / 100000), 2 decimals.
  VALUE_DIVISOR: 100000,
};
