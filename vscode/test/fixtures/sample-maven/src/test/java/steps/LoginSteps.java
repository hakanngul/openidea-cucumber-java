package steps;

import io.cucumber.java.en.Given;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

public class LoginSteps {
    @Given("the user opens the login page")
    public void theUserOpensTheLoginPage() {
    }

    @When("the user logs in as {string} with password {string}")
    public void theUserLogsIn(String user, String password) {
    }

    @Then("the home page is shown")
    public void theHomePageIsShown() {
    }
}
