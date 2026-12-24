Feature: Login

  Background:
    Given the user opens the login page

  Scenario: Valid user reaches the home page
    When the user logs in as "standard_user" with password "secret"
    Then the home page is shown

  Scenario Outline: Login with different users
    When the user logs in as "<user>" with password "<password>"
    Then the banner says "<message>"

    Examples:
      | user          | password | message    |
      | standard_user | secret   | Welcome    |
      | locked_user   | secret   | Locked out |
