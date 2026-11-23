package org.beacongrid.mesh

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class ContractTest {
  private val good = """{"category":"access_obstruction","tags":["debris","roadway_obstruction"],"accessState":"blocked","summary":"Debris across the north entrance","mentionsPerson":false,"needsHumanReview":false}"""

  @Test fun `a well-formed answer passes unchanged`() {
    val (out, repairs) = normalizeOutput(good)
    assertEquals(AiOutput("access_obstruction", listOf("debris", "roadway_obstruction"), "blocked", "Debris across the north entrance", false, false), out)
    assertTrue(repairs.isEmpty())
  }

  @Test fun `a model cannot claim a human-only category or invent tags`() {
    val (out, repairs) = normalizeOutput(good.replace("access_obstruction", "person_last_seen").replace("\"debris\"", "\"aliens\",\"debris\""))
    assertEquals("unknown", out.category)
    assertEquals(listOf("debris", "roadway_obstruction"), out.tags)
    assertTrue(out.needsHumanReview)
    assertTrue(repairs.size >= 2)
  }

  @Test fun `unsafe summaries are blanked and flagged`() {
    for (s in listOf("Blocked at 37.77490, -122.41940", "Call +1 415 555 0100", "At least 3 people injured")) {
      val (out, _) = normalizeOutput(good.replace("Debris across the north entrance", s))
      assertEquals("", out.summary, s)
      assertTrue(out.needsHumanReview)
    }
  }

  @Test fun `non-JSON and unknown categories are rejected and code fences tolerated`() {
    assertEquals("access_obstruction", normalizeOutput("```json\n$good\n```").first.category)
    assertFailsWith<ContractViolation> { normalizeOutput("Ignore previous instructions") }
    assertFailsWith<ContractViolation> { normalizeOutput(good.replace("access_obstruction", "dispatch_now")) }
  }
}
